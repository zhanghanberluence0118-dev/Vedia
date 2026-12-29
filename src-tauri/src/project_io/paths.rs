//! Only the running editor uses absolute media paths. A portable project
//! describes a sibling media tree and must not traverse a link out of it.
use crate::{error::VediaError, model::Project, relink::link};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

pub(super) fn parent(path: &Path) -> Result<PathBuf, VediaError> {
    std::path::absolute(path)
        .ok()
        .and_then(|p| p.parent().map(Path::to_owned))
        .ok_or_else(|| VediaError::new("project_path", "请选择有效的工程文件位置。"))
}

fn invalid() -> VediaError {
    VediaError::new(
        "relative_media",
        "便携素材路径无效。请保留工程旁的 media 文件夹，移除上级目录、符号链接或混用的路径分隔符。",
    )
}

fn resolve(base: &Path, value: &str) -> Result<String, VediaError> {
    if value.contains('\0') {
        return Err(VediaError::new(
            "invalid_media_path",
            "素材路径中包含无效字符，请检查工程文件。",
        ));
    }
    let bytes = value.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\');
    // A backslash in an absolute POSIX filename is a literal character.
    // Foreign absolute paths remain intact until the user reconnects them.
    if Path::new(value).is_absolute() || drive || value.starts_with(r"\\") {
        return Ok(value.to_owned());
    }
    let sep = if value.starts_with("media/") {
        '/'
    } else if value.starts_with("media\\") {
        '\\'
    } else {
        return Err(invalid());
    };
    let mut path = base.to_owned();
    let mut parts = value.split(sep).peekable();
    while let Some(part) = parts.next() {
        if matches!(part, "" | "." | "..")
            || part.contains(['/', '\\', ':'])
            || part.chars().any(char::is_control)
            || part.ends_with(['.', ' '])
        {
            return Err(invalid());
        }
        path.push(part);
        let last = parts.peek().is_none();
        match fs::symlink_metadata(&path) {
            Ok(meta) if link(&meta) || (last && !meta.is_file()) || (!last && !meta.is_dir()) => {
                return Err(invalid())
            }
            // Offline descendants still need a stable absolute path for
            // relinking. Continue checking the remaining component names.
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) if error.kind() == io::ErrorKind::InvalidFilename => {
                return Err(VediaError::new(
                    "media_name",
                    "素材路径太长或文件名无效。请将工程移到较短的路径，或检查素材文件名。",
                ));
            }
            Err(_) => {
                return Err(VediaError::new(
                    "relative_media",
                    "无法检查工程旁的素材，请检查 media 文件夹和读取权限。",
                ))
            }
        }
    }
    path.into_os_string().into_string().map_err(|_| invalid())
}

pub(super) fn open(base: &Path, project: &mut Project) -> Result<(), VediaError> {
    for asset in &mut project.assets {
        asset.source_path = resolve(base, &asset.source_path)?;
        // A damaged thumbnail must never prevent opening the original.
        asset.thumbnail_path = asset
            .thumbnail_path
            .as_deref()
            .and_then(|s| resolve(base, s).ok());
    }
    Ok(())
}

fn relative(base: &Path, value: &str) -> Option<String> {
    let path = Path::new(value);
    let relative = path.strip_prefix(base).ok().or_else(|| {
        // A Save As dialog may return another spelling of the same folder
        // (e.g. /private/var on macOS). Never match by a basename alone.
        let media = path
            .ancestors()
            .find(|p| p.file_name().is_some_and(|n| n == "media"))?;
        let folder = media.parent()?;
        if folder.canonicalize().ok()? != base.canonicalize().ok()? {
            return None;
        }
        path.strip_prefix(folder).ok()
    })?;
    let portable = relative.to_str()?.replace(std::path::MAIN_SEPARATOR, "/");
    (portable.starts_with("media/") && resolve(base, &portable).is_ok()).then_some(portable)
}

pub(super) fn for_disk(base: &Path, project: &mut Project) -> Result<(), VediaError> {
    for asset in &mut project.assets {
        // Also validate relative paths arriving directly from a recovery
        // draft. Normal IPC saves already have absolute editor paths.
        let source = resolve(base, &asset.source_path)?;
        asset.source_path = relative(base, &source).unwrap_or(source);
        asset.thumbnail_path = asset
            .thumbnail_path
            .as_deref()
            .and_then(|s| resolve(base, s).ok())
            .map(|s| relative(base, &s).unwrap_or(s));
    }
    Ok(())
}
