use super::{paths, validate, write};
use crate::{
    error::VediaError,
    model::{Project, SCHEMA_VERSION},
    relink::link,
    timeutil::now_iso,
};
use std::{
    collections::VecDeque,
    fs,
    io::{self, BufRead, BufReader, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};

fn unreadable(error: io::Error) -> VediaError {
    let message = match error.kind() {
        io::ErrorKind::NotFound => "找不到工程文件。请确认文件位置或重新连接存储设备。",
        io::ErrorKind::PermissionDenied => "没有读取工程文件的权限。请检查文件夹权限后重试。",
        io::ErrorKind::InvalidFilename => "工程路径太长或文件名无效。请移到较短的路径后重试。",
        _ => "无法读取工程文件。请检查文件是否完整或已下载到本机。",
    };
    VediaError::new("io_error", message)
}

fn wrong_type() -> VediaError {
    VediaError::new(
        "invalid_project",
        "请选择 Vedia 工程文件或原始的 .vedia.zip 便携工程包。",
    )
}

pub(super) fn bytes(path: &Path) -> Result<Vec<u8>, VediaError> {
    if !path.metadata().map_err(unreadable)?.is_file() {
        return Err(wrong_type());
    }
    let file = fs::File::open(path).map_err(unreadable)?;
    let mut reader = BufReader::new(file);
    // Recognise a whole, potentially multi-gigabyte download before
    // allocating its size or trying to decode it as a text document.
    let head = reader.fill_buf().map_err(unreadable)?;
    if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        return Err(VediaError::new(
            "packed_project",
            "请从「打开工程」选择原始 .vedia.zip 文件，或打开已解压目录中的 project.vedia.json。",
        ));
    }
    if head.is_empty() {
        return Err(VediaError::new(
            "invalid_project",
            "工程文件为空。请检查下载是否完成，或打开备份。",
        ));
    }
    if head.starts_with(b"\xff\xfe") || head.starts_with(b"\xfe\xff") {
        return Err(VediaError::new(
            "invalid_project",
            "工程文件不是 UTF-8 编码。请保留原件，使用 UTF-8 编码的副本打开。",
        ));
    }
    let head = head.strip_prefix(b"\xef\xbb\xbf").unwrap_or(head);
    if head
        .iter()
        .find(|b| !b.is_ascii_whitespace())
        .is_some_and(|&b| b != b'{')
    {
        return Err(wrong_type());
    }
    let mut data = Vec::new();
    reader.read_to_end(&mut data).map_err(unreadable)?;
    Ok(data)
}

pub(crate) fn decode(data: &[u8]) -> Result<Project, VediaError> {
    let data = data.strip_prefix(b"\xef\xbb\xbf").unwrap_or(data);
    let project: Project = serde_json::from_slice(data).map_err(|error| {
        if error.is_data() {
            // A newer project may not contain all fields of this schema.
            #[derive(serde::Deserialize)]
            struct Header {
                schema_version: u32,
            }
            if let Ok(header) = serde_json::from_slice::<Header>(data) {
                if header.schema_version != SCHEMA_VERSION {
                    return validate::unsupported(header.schema_version);
                }
            }
        }
        let reason = if error.is_eof() {
            "工程文件不完整，请重新下载或打开备份。"
        } else if error.is_data() {
            "工程字段缺失或格式不正确，请检查文件版本或打开备份。"
        } else {
            "工程文件的格式或编码有误，请检查原件或打开备份。"
        };
        VediaError::new(
            "invalid_project",
            format!(
                "第 {} 行第 {} 列附近，{reason}",
                error.line().max(1),
                error.column().max(1)
            ),
        )
    })?;
    validate::project(&project)?;
    Ok(project)
}

// Save commands may deliver successive snapshots with the same editor
// timestamp. Track the exact bytes we last opened or wrote instead, and
// serialize local opens/saves so an older read can't replace a newer entry.
type Versions = VecDeque<(PathBuf, u64)>;
static RECENT: Mutex<Versions> = Mutex::new(VecDeque::new());

fn identity(path: &Path) -> PathBuf {
    // A file deleted outside Vedia can no longer be canonicalized. Resolve
    // its parent too so folder aliases still find the last opened version.
    path.canonicalize()
        .or_else(|_| {
            let absolute = std::path::absolute(path)?;
            match (absolute.parent(), absolute.file_name()) {
                (Some(dir), Some(name)) => dir.canonicalize().map(|parent| parent.join(name)),
                _ => Ok(absolute),
            }
        })
        .or_else(|_| std::path::absolute(path))
        .unwrap_or_else(|_| path.to_owned())
}

fn remember(versions: &mut Versions, path: &Path, data: &[u8]) {
    let key = identity(path);
    versions.retain(|(known, _)| *known != key);
    if versions.len() == 64 {
        versions.pop_front();
    }
    versions.push_back((key, write::version(data)));
}

// A validated portable manifest has just been published at a new path.
// Track the exact extracted bytes without reopening an externally mutable path.
pub(crate) fn remember_import(path: &Path, data: &[u8]) {
    let mut versions = RECENT.lock().unwrap_or_else(|e| e.into_inner());
    remember(&mut versions, path, data);
}

pub fn load_project_file(path: &Path) -> Result<Project, VediaError> {
    // If a project was opened through a shortcut, media belongs to the
    // actual document's folder, never a same-named folder beside the link.
    let target;
    let path = if link(&fs::symlink_metadata(path).map_err(unreadable)?) {
        target = path.canonicalize().map_err(unreadable)?;
        &target
    } else {
        path
    };
    let mut versions = RECENT.lock().unwrap_or_else(|e| e.into_inner());
    let data = bytes(path)?;
    let mut project = decode(&data)?;
    paths::open(&paths::parent(path)?, &mut project)?;
    remember(&mut versions, path, &data);
    Ok(project)
}

pub fn save_project_file(path: &Path, project: &mut Project) -> Result<(), VediaError> {
    validate::project(project)?;
    let mut versions = RECENT.lock().unwrap_or_else(|e| e.into_inner());
    let key = identity(path);
    let expected = versions
        .iter()
        .find(|(known, _)| *known == key)
        .map(|(_, v)| *v);
    let base = paths::parent(path)?;
    let mut disk = project.clone();
    disk.updated_at = now_iso();
    paths::open(&base, &mut disk)?;
    let target = write::Target::prepare(path, &disk, expected)?;
    paths::for_disk(&base, &mut disk);
    let data = serde_json::to_vec_pretty(&disk)
        .map_err(|_| VediaError::new("serialize_error", "工程数据无法保存。请检查最近的修改。"))?;
    target.publish(&data)?;
    remember(&mut versions, path, &data);
    project.updated_at = disk.updated_at;
    Ok(())
}
