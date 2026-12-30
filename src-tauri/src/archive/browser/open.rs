use super::{
    cancelled, changed, document, invalid, no_space, paths, read_error,
    stage::Stage,
    write_error,
    zip::{self, Member},
    AssetKind, Job, Opened, Progress, Project, VediaError, BLOCK, MANIFEST,
};
use crate::archive::{actual_dir, available_bytes, destination, link, stamp};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::Write,
    path::Path,
    sync::atomic::AtomicBool,
};

fn selected(path: &Path) -> Result<(File, String, u64), VediaError> {
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err(invalid("请选择原始的 .vedia.zip 工程包。"));
    }
    let meta = fs::symlink_metadata(path).map_err(read_error)?;
    if !meta.is_file() || link(&meta) {
        return Err(invalid("请选择本机工程包文件，不能使用目录或符号链接。"));
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(read_error)?;
    let original = stamp(&meta);
    if stamp(&file.metadata().map_err(read_error)?) != original {
        return Err(changed());
    }
    Ok((file, original, meta.len()))
}

/// Exact matching is important. A case-insensitive disk must not make a
/// missing original appear to be present. Include the whole browser bin.
fn attach(
    project: &mut Project,
    members: &[Member],
    base: &Path,
    cancel: &AtomicBool,
) -> Result<(), VediaError> {
    let media: HashMap<_, _> = members
        .iter()
        .filter(|m| m.name != MANIFEST)
        .map(|m| (m.name.as_str(), paths::kind(&m.name)))
        .collect();
    let mut used = HashSet::new();
    let mut resolve = |value: &mut String, kind: AssetKind, i: usize| {
        let Some((&path, Some(found))) = media.get_key_value(value.as_str()) else {
            return Err(invalid(format!(
                "工程包中缺少第 {i} 项素材的原件或缩略图。"
            )));
        };
        if *found != kind {
            return Err(invalid(format!(
                "第 {i} 项素材的格式与工程说明中的类型不符。"
            )));
        }
        used.insert(path);
        // The only values joined here came from the validated directory.
        // A project-supplied absolute path can never authorize a read.
        let absolute = base.join(path);
        #[cfg(unix)]
        if absolute.as_os_str().len() >= libc::PATH_MAX as usize {
            return Err(invalid("解包后素材路径过长，请选择较短的目标目录。"));
        }
        *value = absolute
            .into_os_string()
            .into_string()
            .map_err(|_| invalid("目标目录名称编码无效，请更换目录。"))?;
        Ok(())
    };
    for (i, asset) in project.assets.iter_mut().enumerate() {
        cancelled(cancel)?;
        resolve(&mut asset.source_path, asset.kind, i + 1)?;
        if let Some(thumb) = &mut asset.thumbnail_path {
            resolve(thumb, AssetKind::Image, i + 1)?;
        }
    }
    if used.len() != media.len() {
        return Err(invalid("工程包存在工程说明未登记的文件。"));
    }
    Ok(())
}

pub fn open(
    path: &Path,
    parent: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Progress),
) -> Result<Opened, VediaError> {
    cancelled(cancel)?;
    let parent = actual_dir(parent)?;
    let (mut file, original, len) = selected(path)?;
    let members = zip::directory(&mut file, len, cancel)?;
    let manifest = members
        .iter()
        .find(|m| m.name == MANIFEST)
        .ok_or_else(|| invalid("工程包根目录缺少 project.vedia.json。"))?;
    let total = members.iter().map(|m| m.size).sum();
    let mut job = Job::new(cancel, &mut progress, total, members.len());
    let mut buffer = vec![0; BLOCK];
    let mut data = Vec::with_capacity(manifest.size as usize);
    manifest.extract(&mut file, &mut data, &mut buffer, &mut job)?;
    let mut project = document::parse(&data, cancel)?;
    let folder = destination(&parent, &paths::stem(&project.name), "")?;
    attach(&mut project, &members, &folder, cancel)?;
    if available_bytes(&parent).is_some_and(|n| n < total) {
        return Err(no_space());
    }

    cancelled(cancel)?;
    let mut stage = Stage::new(&parent)?;
    for member in &members {
        if member.name == MANIFEST {
            continue;
        }
        cancelled(cancel)?;
        let mut copy = stage.create(&member.name)?;
        member.extract(&mut file, &mut copy, &mut buffer, &mut job)?;
        copy.sync_all().map_err(write_error)?;
        stage.seal(&copy)?;
    }
    // Preserve the validated original JSON byte for byte. Only the in-memory
    // copy has absolute paths, as when opening an existing project folder.
    {
        let mut copy = stage.create(MANIFEST)?;
        for chunk in data.chunks(BLOCK) {
            cancelled(cancel)?;
            copy.write_all(chunk).map_err(write_error)?;
        }
        copy.sync_all().map_err(write_error)?;
        stage.seal(&copy)?;
    }
    if stamp(&file.metadata().map_err(read_error)?) != original
        || stamp(&fs::symlink_metadata(path).map_err(read_error)?) != original
    {
        return Err(changed());
    }
    stage.publish_dir(&folder, cancel)?;
    let path = folder.join(MANIFEST);
    crate::project_io::remember_import(&path, &data);
    job.finish();
    Ok(Opened { path, project })
}
