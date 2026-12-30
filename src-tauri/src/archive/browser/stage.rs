//! Publish a complete transfer in one exclusive rename on the chosen volume.
//! The random private directory also isolates a partial package from readers.
use super::{cancelled, changed, invalid, write_error, VediaError};
use crate::{
    archive::{link, stamp},
    media::publish_new,
    timeutil::new_id,
};
use std::{
    collections::HashMap,
    fs::{self, File, Metadata, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

#[cfg(unix)]
type Identity = (u64, u64);
#[cfg(not(unix))]
type Identity = Option<std::time::SystemTime>;

fn identity(m: &Metadata) -> Identity {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (m.dev(), m.ino())
    }
    #[cfg(not(unix))]
    {
        m.created().ok()
    }
}

fn mkdir(path: &Path) -> Result<Identity, VediaError> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(write_error)?;
    directory_id(path)
}

fn directory_id(path: &Path) -> Result<Identity, VediaError> {
    let meta = fs::symlink_metadata(path).map_err(|_| changed())?;
    if !meta.is_dir() || link(&meta) {
        return Err(changed());
    }
    Ok(identity(&meta))
}

struct Created {
    path: PathBuf,
    identity: Identity,
    sealed: Option<String>,
}

impl Created {
    fn intact(&self, root: &Path) -> bool {
        fs::symlink_metadata(root.join(&self.path)).is_ok_and(|meta| {
            meta.is_file()
                && !link(&meta)
                && identity(&meta) == self.identity
                && self
                    .sealed
                    .as_ref()
                    .is_none_or(|state| state == &stamp(&meta))
        })
    }
}

pub(crate) struct Stage {
    parent: Identity,
    root: PathBuf,
    dirs: HashMap<PathBuf, Identity>,
    files: Vec<Created>,
}

impl Stage {
    pub fn new(parent: &Path) -> Result<Self, VediaError> {
        let root = parent.join(format!(".vedia-transfer-{}", new_id()));
        let parent = directory_id(parent)?;
        let id = mkdir(&root)?;
        Ok(Self {
            parent,
            root,
            dirs: HashMap::from([(PathBuf::new(), id)]),
            files: Vec::new(),
        })
    }

    fn check(&self, rel: &Path) -> Result<(), VediaError> {
        // Walk from the selected parent towards the file (at most eight
        // levels). Joining an empty path would append a slash and let the
        // OS follow a directory link instead of checking the root itself.
        let id = if let Some(parent) = rel.parent() {
            self.check(parent)?;
            directory_id(&self.root.join(rel))?
        } else {
            if directory_id(self.root.parent().ok_or_else(changed)?)? != self.parent {
                return Err(changed());
            }
            directory_id(&self.root)?
        };
        if self.dirs.get(rel) != Some(&id) {
            return Err(changed());
        }
        Ok(())
    }

    /// A caller passes only a validated member name or the application's
    /// own fixed filename. Never reuse a directory created by another writer.
    pub fn create(&mut self, name: &str) -> Result<File, VediaError> {
        let path = Path::new(name);
        let mut parent = PathBuf::new();
        self.check(&parent)?;
        for part in path.parent().ok_or_else(changed)?.components() {
            let std::path::Component::Normal(part) = part else {
                return Err(changed());
            };
            parent.push(part);
            if self.dirs.contains_key(&parent) {
                self.check(&parent)?;
            } else {
                let id = mkdir(&self.root.join(&parent))?;
                self.dirs.insert(parent.clone(), id);
            }
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        }
        let file = options.open(self.root.join(path)).map_err(write_error)?;
        let id = identity(&file.metadata().map_err(write_error)?);
        self.files.push(Created {
            path: path.to_owned(),
            identity: id,
            sealed: None,
        });
        Ok(file)
    }

    pub fn seal(&mut self, file: &File) -> Result<(), VediaError> {
        let meta = file.metadata().map_err(write_error)?;
        let entry = self.files.last_mut().ok_or_else(changed)?;
        if identity(&meta) != entry.identity {
            return Err(changed());
        }
        entry.sealed = Some(stamp(&meta));
        Ok(())
    }

    fn verify(&self, cancel: &AtomicBool) -> Result<(), VediaError> {
        let mut count = 1; // root
        for dir in self.dirs.keys() {
            cancelled(cancel)?;
            self.check(dir)?;
            for entry in fs::read_dir(self.root.join(dir)).map_err(write_error)? {
                cancelled(cancel)?;
                entry.map_err(write_error)?;
                count += 1;
                if count > self.files.len() + self.dirs.len() {
                    return Err(changed());
                }
            }
        }
        if count != self.files.len() + self.dirs.len() {
            return Err(changed());
        }
        for file in &self.files {
            cancelled(cancel)?;
            if file.sealed.is_none() || !self.intact_parents(&file.path) || !file.intact(&self.root)
            {
                return Err(changed());
            }
        }
        cancelled(cancel)
    }

    pub fn publish_file(mut self, target: &Path, cancel: &AtomicBool) -> Result<(), VediaError> {
        self.verify(cancel)?;
        let [file] = self.files.as_slice() else {
            return Err(changed());
        };
        publish_new(&self.root.join(&file.path), target).map_err(write_error)?;
        self.files.clear();
        Ok(())
    }

    pub fn publish_dir(mut self, target: &Path, cancel: &AtomicBool) -> Result<(), VediaError> {
        self.verify(cancel)?;
        rename_dir(&self.root, target).map_err(|e| match e.kind() {
            io::ErrorKind::Unsupported => invalid("该磁盘不支持安全创建工程目录，请选择本机目录。"),
            _ => write_error(e),
        })?;
        self.files.clear();
        self.dirs.clear();
        Ok(())
    }

    fn intact_parents(&self, relative: &Path) -> bool {
        relative.parent().is_none_or(|dir| self.check(dir).is_ok())
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        // Do not recurse into, remove or follow unrelated items even if
        // another process populated or replaced our private directory.
        for file in &self.files {
            if self.intact_parents(&file.path) && file.intact(&self.root) {
                let _ = fs::remove_file(self.root.join(&file.path));
            }
        }
        let mut dirs: Vec<_> = self.dirs.keys().collect();
        dirs.sort_unstable_by_key(|d| std::cmp::Reverse(d.as_os_str().len()));
        for dir in dirs {
            if self.intact_parents(dir) && self.check(dir).is_ok() {
                let _ = fs::remove_dir(self.root.join(dir));
            }
        }
    }
}

// A normal rename may silently replace an empty destination directory.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rename_dir(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let from = std::ffi::CString::new(from.as_os_str().as_bytes())?;
    let to = std::ffi::CString::new(to.as_os_str().as_bytes())?;
    // SAFETY: both paths are live NUL-terminated strings. An exclusive
    // rename asks the kernel to reject a newly occupied name atomically.
    let result = unsafe {
        #[cfg(target_os = "macos")]
        {
            libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL)
        }
        #[cfg(target_os = "linux")]
        {
            libc::renameat2(
                libc::AT_FDCWD,
                from.as_ptr(),
                libc::AT_FDCWD,
                to.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        }
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn rename_dir(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileW(from: *const u16, to: *const u16) -> i32;
    }
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<u16>>();
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both UTF-16 buffers are terminated and live until return.
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn rename_dir(_: &Path, _: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}
