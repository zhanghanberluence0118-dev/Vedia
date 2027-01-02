//! The save dialog authorizes replacement of the file the editor saw.
//! Re-check that exact destination after the (possibly long) render.
use super::{cancelled, source_stamp};
use crate::{error::VediaError, model::Project, project_io::references, relink::link};
use std::{
    fs, io,
    io::Write,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

// Command::spawn forks before CLOEXEC drops inherited descriptors. A sibling
// thread's flock can therefore survive for a few milliseconds after that
// thread closes its own handle. Retry only WouldBlock; a real second editor
// still fails once the child has exec'd. Windows file locks are checked here
// too, so a destination another window is holding stays untouched.
fn lock_existing(file: &fs::File) -> Result<(), VediaError> {
    let mut delay = 5;
    for attempt in 0..8 {
        match file.try_lock() {
            Ok(()) => {
                // Windows locks are mandatory: keeping one would block this
                // process from reading the destination, and would stop the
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
                    "output_busy",
                    "其他窗口正在使用该文件，请稍后重试或更换文件名。",
                ));
            }
            Err(fs::TryLockError::Error(_)) => return Ok(()),
        }
    }
    Ok(())
}

fn changed() -> VediaError {
    VediaError::new(
        "output_changed",
        "导出期间目标文件已被修改、移动或占用。请核对已有文件，或换一个名称重新导出。",
    )
}

fn failed(error: io::Error) -> VediaError {
    match error.kind() {
        io::ErrorKind::AlreadyExists => changed(),
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded | io::ErrorKind::FileTooLarge => {
            super::no_space()
        }
        io::ErrorKind::InvalidFilename => VediaError::new(
            "invalid_output",
            "导出路径太长或文件名无效。请缩短文件名或更换目录。",
        ),
        _ => VediaError::new(
            "output_write",
            "无法保存导出文件，请检查文件权限、目录和可用空间。",
        ),
    }
}

pub(crate) struct Target<'a> {
    path: &'a Path,
    // Hold the current file open through commit. Cooperating editors can
    // use an advisory lock, and the stamp also detects other writers.
    existing: Option<(u64, fs::File)>,
}

impl<'a> Target<'a> {
    pub(crate) fn prepare(project: &Project, path: &'a Path) -> Result<Self, VediaError> {
        let meta = match fs::symlink_metadata(path) {
            Ok(m) => Some(m),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(failed(e)),
        };
        if references(project, path, meta.as_ref()) {
            return Err(VediaError::new(
                "source_conflict",
                "导出位置与原素材或缩略图相同，请更换文件名。",
            ));
        }
        let Some(meta) = meta else {
            return Ok(Self {
                path,
                existing: None,
            });
        };
        if link(&meta) || !meta.is_file() || meta.permissions().readonly() {
            return Err(VediaError::new(
                "invalid_output",
                "无法替换链接、目录或只读文件，请换一个名称导出。",
            ));
        }
        let stamp = source_stamp(path, &meta).map_err(failed)?;
        let file = fs::File::open(path).map_err(failed)?;
        lock_existing(&file)?;
        Ok(Self {
            path,
            existing: Some((stamp, file)),
        })
    }

    /// Stream a document to a sibling file. Nothing at the chosen name
    /// changes until both the write and the destination recheck succeed.
    pub(crate) fn write_document(
        self,
        render: impl FnOnce(&mut dyn Write) -> io::Result<()>,
    ) -> Result<(), VediaError> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(failed)?;
        }
        let stage = self
            .path
            .with_file_name(format!(".vedia-{}.tmp", crate::timeutil::new_id()));
        let file = fs::File::create_new(&stage).map_err(failed)?;
        let owns_stage = || {
            let Ok(stamp) = file.metadata().and_then(|m| source_stamp(&stage, &m)) else {
                return false;
            };
            fs::symlink_metadata(&stage).is_ok_and(|m| {
                m.is_file() && !link(&m) && source_stamp(&stage, &m).ok() == Some(stamp)
            })
        };
        let result = (|| {
            let mut out = io::BufWriter::with_capacity(64 * 1024, &file);
            render(&mut out)
                .and_then(|_| out.flush())
                .and_then(|_| file.sync_all())
                .map_err(failed)?;
            if !owns_stage() {
                return Err(changed());
            }
            self.publish(&stage, &AtomicBool::new(false))
        })();
        if result.is_err() && owns_stage() {
            let _ = fs::remove_file(&stage);
        }
        result
    }

    pub(super) fn check(&self, cancel: &AtomicBool) -> Result<(), VediaError> {
        if cancel.load(Ordering::Acquire) {
            return Err(cancelled());
        }
        match (fs::symlink_metadata(self.path), &self.existing) {
            (Err(e), None) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            (Ok(m), Some((stamp, _)))
                if m.is_file()
                    && !link(&m)
                    && !m.permissions().readonly()
                    && source_stamp(self.path, &m).ok() == Some(*stamp) =>
            {
                Ok(())
            }
            _ => Err(changed()),
        }
    }

    pub(super) fn publish(&self, stage: &Path, cancel: &AtomicBool) -> Result<(), VediaError> {
        self.check(cancel)?;
        if self.existing.is_some() {
            fs::rename(stage, self.path).map_err(failed)
        } else {
            publish_new(stage, self.path).map_err(failed)
        }
    }
}

// A normal rename can replace a destination which appeared after our check.
// Darwin's exclusive rename also works on volumes without hard links.
pub(crate) fn publish_new(stage: &Path, path: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let from = std::ffi::CString::new(stage.as_os_str().as_bytes())?;
        let to = std::ffi::CString::new(path.as_os_str().as_bytes())?;
        // SAFETY: Both paths are live NUL-terminated strings. RENAME_EXCL
        // asks the kernel to fail atomically if the destination now exists.
        if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if !matches!(
            error.raw_os_error(),
            Some(libc::ENOTSUP | libc::EINVAL | libc::ENOSYS)
        ) {
            return Err(error);
        }
    }
    fs::hard_link(stage, path)?;
    let _ = fs::remove_file(stage);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timeutil::new_id;
    use std::sync::Barrier;

    #[test]
    fn a_streamed_document_rechecks_new_and_existing_destinations_and_cleans_failures() {
        let root = std::env::temp_dir().join(format!("vedia-document-{}", new_id()));
        let project = Project::new("交接", "16:9", "25");
        let path = root.join("复剪.fcpxml");
        // First another editor creates the file, then edits a previous file.
        for text in ["new notes", "revision after export started"] {
            let error = Target::prepare(&project, &path)
                .unwrap()
                .write_document(|out| {
                    out.write_all(b"pending")?;
                    fs::write(&path, text)
                })
                .unwrap_err();
            assert_eq!(error.code, "output_changed");
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
            assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        }
        let previous = fs::read(&path).unwrap();
        let error = Target::prepare(&project, &path)
            .unwrap()
            .write_document(|out| {
                out.write_all(&[0; 128 * 1024])?;
                Err(io::ErrorKind::WriteZero.into())
            })
            .unwrap_err();
        assert_eq!(error.code, "output_write");
        assert_eq!(fs::read(&path).unwrap(), previous);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        Target::prepare(&project, &path)
            .unwrap()
            .write_document(|out| out.write_all(b"finished"))
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"finished");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_one_new_delivery_can_claim_a_path_seen_as_empty() {
        let root = std::env::temp_dir().join(format!("vedia-output-{}", new_id()));
        fs::create_dir(&root).unwrap();
        let out = root.join("成片.mp4");
        let p = Project::new("并发", "16:9", "25");
        let ready = Barrier::new(8);
        let cancel = AtomicBool::new(false);
        let results = std::thread::scope(|scope| {
            let workers: Vec<_> = (0u8..8)
                .map(|i| {
                    let file = root.join(format!("{i}.tmp"));
                    fs::write(&file, [i]).unwrap();
                    let target = Target::prepare(&p, &out).unwrap();
                    let (ready, cancel) = (&ready, &cancel);
                    scope.spawn(move || {
                        ready.wait();
                        target.publish(&file, cancel).map(|_| i)
                    })
                })
                .collect();
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .collect::<Vec<_>>()
        });
        let winners: Vec<_> = results
            .iter()
            .filter_map(|r| r.as_ref().ok().copied())
            .collect();
        assert_eq!(winners.len(), 1);
        assert_eq!(fs::read(out).unwrap(), winners);
        for error in results.into_iter().filter_map(Result::err) {
            assert_eq!(error.code, "output_changed");
        }
        fs::remove_dir_all(root).unwrap();
    }
}
