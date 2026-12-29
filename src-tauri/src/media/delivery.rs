//! The save dialog authorizes replacement of the file the editor saw.
//! Re-check that exact destination after the (possibly long) render.
use super::{cancelled, source_stamp};
use crate::{error::VediaError, model::Project, project_io::references, relink::link};
use std::{
    fs, io,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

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
            "无法保存成片，请检查文件权限、目录和可用空间。",
        ),
    }
}

pub(super) struct Target<'a> {
    path: &'a Path,
    // Hold the current file open through commit. Cooperating editors can
    // use an advisory lock, and the stamp also detects other writers.
    existing: Option<(u64, fs::File)>,
}

impl<'a> Target<'a> {
    pub(super) fn prepare(project: &Project, path: &'a Path) -> Result<Self, VediaError> {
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
        #[cfg(unix)]
        if let Err(fs::TryLockError::WouldBlock) = file.try_lock() {
            return Err(VediaError::new(
                "output_busy",
                "其他窗口正在使用该成片，请稍后重试或更换文件名。",
            ));
        }
        Ok(Self {
            path,
            existing: Some((stamp, file)),
        })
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
