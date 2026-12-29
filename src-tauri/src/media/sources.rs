//! A long export can reopen the same source in several batches. Capture
//! only the files the selected range actually uses and verify them before
//! replacing a delivery, even when a new take has the same name and length.
use crate::{
    error::VediaError,
    model::{Asset, Project},
};
use std::{
    collections::HashMap,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
};

pub(crate) fn source_stamp(path: &Path, meta: &fs::Metadata) -> std::io::Result<u64> {
    let mut key = DefaultHasher::new();
    path.canonicalize()?.hash(&mut key);
    meta.len().hash(&mut key);
    meta.modified()?.hash(&mut key);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()).hash(&mut key);
    }
    Ok(key.finish())
}

fn read_stamp(path: &Path) -> Option<u64> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    source_stamp(path, &meta).ok()
}

#[derive(Default)]
pub(super) struct Sources(HashMap<PathBuf, u64>);

impl Sources {
    pub(super) fn include(&mut self, asset: &Asset) -> bool {
        let path = Path::new(&asset.source_path);
        if self.0.contains_key(path) {
            return true;
        }
        let Some(stamp) = read_stamp(path) else {
            return false;
        };
        self.0.insert(path.to_owned(), stamp);
        true
    }

    pub(super) fn audio<'a>(
        &mut self,
        project: &'a Project,
        id: &str,
        label: &str,
    ) -> Result<&'a Asset, VediaError> {
        project
            .asset(id)
            .filter(|a| a.has_audio && self.include(a))
            .ok_or_else(|| {
                VediaError::new(
                    "missing_audio",
                    format!("「{label}」找不到音频，请重新指定素材。"),
                )
            })
    }

    fn check(path: &Path, stamp: u64) -> Result<(), VediaError> {
        if read_stamp(path) != Some(stamp) {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            return Err(VediaError::new(
                "source_changed",
                format!("导出期间「{name}」发生了变化，原成片已保留。请检查素材后重新导出。"),
            ));
        }
        Ok(())
    }

    pub(super) fn verify_inputs<'a>(
        &self,
        inputs: impl Iterator<Item = &'a Asset>,
    ) -> Result<(), VediaError> {
        for asset in inputs {
            let path = Path::new(&asset.source_path);
            // A muted voice can still be attached to the assembled shot.
            if let Some(&stamp) = self.0.get(path) {
                Self::check(path, stamp)?;
            }
        }
        Ok(())
    }

    pub(super) fn verify(&self) -> Result<(), VediaError> {
        for (path, &stamp) in &self.0 {
            Self::check(path, stamp)?;
        }
        Ok(())
    }
}
