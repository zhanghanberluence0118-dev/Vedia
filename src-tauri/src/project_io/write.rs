//! Guard the editor's original files, reject stale snapshots, and publish a
//! fully synced document. The destination is the only user file we modify.
use super::storage::{bytes, decode};
use crate::{
    error::VediaError, media::source_stamp, model::Project, relink::link, timeutil::new_id,
};
use std::{
    fs::{self, File, Metadata},
    hash::{DefaultHasher, Hash, Hasher},
    io::{self, Write},
    path::Path,
};

pub(super) fn version(data: &[u8]) -> u64 {
    let mut h = DefaultHasher::new();
    data.hash(&mut h);
    h.finish()
}

fn lock_existing(file: &File) -> Result<(), VediaError> {
    let mut delay = 5;
    for attempt in 0..8 {
        match file.try_lock() {
            Ok(()) => {
                // Windows locks are mandatory: keeping one would block the
                // following read of this project, and would stop the publish
                // recheck from seeing another writer's change. A lock another
                // editor still holds already failed above.
                #[cfg(windows)]
                {
                    let _ = file.unlock();
                }
                return Ok(());
            }
            Err(fs::TryLockError::WouldBlock) if attempt < 7 => {
                std::thread::sleep(std::time::Duration::from_millis(delay));
                delay = (delay * 2).min(40);
            }
            Err(fs::TryLockError::WouldBlock) => {
                return Err(VediaError::new(
                    "project_busy",
                    "其他窗口正在保存这个工程。请稍后重试或另存为新文件。",
                ));
            }
            Err(fs::TryLockError::Error(_)) => return Ok(()),
        }
    }
    Ok(())
}

fn changed() -> VediaError {
    VediaError::new(
        "project_changed",
        "磁盘上的工程已被修改或移动。请将当前剪辑另存为新文件，再核对两个版本。",
    )
}

fn failed(e: io::Error) -> VediaError {
    let message = match e.kind() {
        io::ErrorKind::InvalidFilename => "工程路径太长或文件名无效。请缩短文件名或换一个目录。",
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => {
            "没有写入权限，请另存到可写的文件夹。"
        }
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded | io::ErrorKind::FileTooLarge => {
            "空间不足或文件超出存储限制。请腾出空间，或将工程另存到其他磁盘。"
        }
        _ => "未能保存工程。请检查可用空间、文件名与目录权限。",
    };
    VediaError::new("io_error", message)
}

// Shared by project saves and exports. A source is protected even when
// offline, when reached through another folder, or when it is a thumbnail.
pub(crate) fn references(project: &Project, path: &Path, target: Option<&Metadata>) -> bool {
    let absolute = std::path::absolute(path).ok();
    let mut checked = std::collections::HashSet::new();
    project
        .assets
        .iter()
        .flat_map(|a| std::iter::once(&a.source_path).chain(a.thumbnail_path.iter()))
        .any(|value| {
            let source = Path::new(value);
            // Offline originals still own their names.
            if source == path || Some(source) == absolute.as_deref() {
                return true;
            }
            if !source.is_absolute() {
                return false;
            }
            let Some(target) = target else {
                // The same missing file may be reached via a folder alias.
                return source.file_name() == path.file_name()
                    && source
                        .parent()
                        .and_then(|p| p.canonicalize().ok())
                        .is_some_and(|parent| {
                            Some(parent) == path.parent().and_then(|p| p.canonicalize().ok())
                        });
            };
            // Images reuse their path as the thumbnail. Repeated takes
            // can reference the same file hundreds of times.
            if !checked.insert(value) {
                return false;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                source
                    .metadata()
                    .is_ok_and(|s| s.dev() == target.dev() && s.ino() == target.ino())
            }
            #[cfg(not(unix))]
            {
                let _ = target;
                source
                    .canonicalize()
                    .is_ok_and(|s| Some(s) == path.canonicalize().ok())
            }
        })
}

pub(super) struct Target<'a> {
    path: &'a Path,
    existing: Option<(u64, Option<u64>)>,
    _lock: Option<File>,
}

impl<'a> Target<'a> {
    pub(super) fn prepare(
        path: &'a Path,
        project: &Project,
        expected: Option<u64>,
    ) -> Result<Self, VediaError> {
        let meta = match fs::symlink_metadata(path) {
            Ok(m) => Some(m),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(failed(e)),
        };
        if references(project, path, meta.as_ref()) {
            return Err(VediaError::new(
                "source_conflict",
                "保存位置与原素材或缩略图相同。请选择其他工程文件名。",
            ));
        }
        let Some(meta) = meta else {
            if expected.is_some() {
                return Err(changed());
            }
            return Ok(Self {
                path,
                existing: None,
                _lock: None,
            });
        };
        if link(&meta) || !meta.is_file() {
            return Err(VediaError::new(
                "project_path",
                "保存位置是链接或目录。请选择实际的工程文件，或另存为新文件。",
            ));
        }
        // A writable parent directory can otherwise allow rename over a
        // document the editor deliberately marked read-only.
        if meta.permissions().readonly() {
            return Err(VediaError::new(
                "read_only_project",
                "这个工程是只读文件。请将当前剪辑另存为新文件。",
            ));
        }
        // Cooperating editors cannot both pass the revision check. On
        // volumes without advisory locks we still verify the bytes again
        // immediately before replacing the destination.
        let file = File::open(path).map_err(failed)?;
        lock_existing(&file)?;
        let unrelated = || {
            VediaError::new(
                "existing_file",
                "所选文件不是可以覆盖的 Vedia 工程。请另存为新文件。",
            )
        };
        let data = bytes(path).map_err(|_| {
            if expected.is_some() {
                changed()
            } else {
                unrelated()
            }
        })?;
        let current = version(&data);
        if let Some(prior) = expected {
            if current != prior {
                return Err(changed());
            }
        } else if decode(&data).is_err() {
            // A confirmed Save As may intentionally replace another Vedia
            // project, but never arbitrary JSON, media or a newer schema.
            return Err(unrelated());
        }
        Ok(Self {
            path,
            existing: Some((current, source_stamp(path, &meta).ok())),
            _lock: Some(file),
        })
    }

    pub(super) fn publish(self, data: &[u8]) -> Result<(), VediaError> {
        if let Some(folder) = self.path.parent() {
            fs::create_dir_all(folder).map_err(failed)?;
        }
        let stage = self.path.with_file_name(format!(".vedia-{}.tmp", new_id()));
        write_new(&stage, data).map_err(failed)?;
        let result = if let Some((expected, stamp)) = self.existing {
            // Check the path again after reading the bytes. Another program
            // can swap a document while an open file still holds old data.
            if bytes(self.path).is_ok_and(|b| version(&b) == expected)
                && fs::symlink_metadata(self.path).is_ok_and(|m| {
                    m.is_file()
                        && !link(&m)
                        && !m.permissions().readonly()
                        && stamp.is_none_or(|s| source_stamp(self.path, &m).ok() == Some(s))
                })
            {
                fs::rename(&stage, self.path).map_err(failed)
            } else {
                Err(changed())
            }
        } else {
            // A concurrent Save As must not replace a file that just arrived.
            // Some removable volumes lack hard links; create_new is exclusive
            // there too and cleans up a partial write on failure.
            match fs::hard_link(&stage, self.path) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(changed()),
                Err(_) => write_new(self.path, data).map_err(|e| {
                    if e.kind() == io::ErrorKind::AlreadyExists {
                        changed()
                    } else {
                        failed(e)
                    }
                }),
            }
        };
        if self.existing.is_none() || result.is_err() {
            let _ = fs::remove_file(&stage);
        }
        result
    }
}

fn write_new(path: &Path, data: &[u8]) -> io::Result<()> {
    let mut file = File::create_new(path)?;
    let result = file.write_all(data).and_then(|_| file.sync_all());
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_arriving_or_changing_during_save_is_not_replaced() {
        let dir = std::env::temp_dir().join(new_id());
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("剪辑.json");
        let project = Project::new("原剪", "16:9", "25/1");
        let data = serde_json::to_vec(&project).unwrap();
        for existing in [false, true] {
            if existing {
                fs::write(&path, &data).unwrap();
            }
            let pending = Target::prepare(&path, &project, None).unwrap();
            fs::write(&path, b"another writer").unwrap();
            let error = pending.publish(&data).unwrap_err();
            assert_eq!(error.code, "project_changed");
            assert_eq!(fs::read(&path).unwrap(), b"another writer");
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
