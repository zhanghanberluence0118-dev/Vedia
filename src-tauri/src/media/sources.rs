//! A long export can reopen the same source in several batches. Capture
//! only the files the selected range actually uses and verify them before
//! replacing a delivery, even when a new take has the same name and length.
use super::{audio, cancelled, details, resolve_binary};
use crate::{
    error::VediaError,
    model::{Asset, AssetKind},
};
use std::{
    collections::HashMap,
    fs,
    hash::{DefaultHasher, Hash, Hasher},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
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
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // A replacement can keep the same name, length and write time. The
        // creation time and file index change when that take is swapped in.
        meta.creation_time().hash(&mut key);
        windows_identity(path)?.hash(&mut key);
    }
    Ok(key.finish())
}

#[cfg(windows)]
fn windows_identity(path: &Path) -> std::io::Result<(u32, u64)> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[repr(C)]
    struct Info {
        attributes: u32,
        creation: FileTime,
        access: FileTime,
        write: FileTime,
        volume: u32,
        size_high: u32,
        size_low: u32,
        links: u32,
        index_high: u32,
        index_low: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut Info) -> i32;
    }
    // FILE_READ_ATTRIBUTES, shared with readers and writers already holding the source.
    let file = fs::OpenOptions::new()
        .access_mode(0x0080)
        .share_mode(0x0001 | 0x0002 | 0x0004)
        .open(path)?;
    let mut info = std::mem::MaybeUninit::<Info>::uninit();
    // SAFETY: the handle stays open for this call, and Info matches
    // BY_HANDLE_FILE_INFORMATION.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    let info = unsafe { info.assume_init() };
    let index = (u64::from(info.index_high) << 32) | u64::from(info.index_low);
    Ok((info.volume, index))
}

pub(super) fn read_stamp(path: &Path) -> Option<u64> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    source_stamp(path, &meta).ok()
}

struct Source {
    stamp: u64,
    // Furthest required point on each selected track (picture, sound).
    through_us: [i64; 2],
    details: Option<details::Details>,
    estimated_audio: bool,
}

#[derive(Default)]
pub(super) struct Sources(HashMap<PathBuf, Source>);

impl Sources {
    pub(super) fn include(&mut self, asset: &Asset, through_us: [i64; 2]) -> bool {
        let path = Path::new(&asset.source_path);
        // Looping stills have no media end. For timed clips, check only
        // the part of the original needed by this export.
        let through_us = if asset.kind == AssetKind::Image {
            [0; 2]
        } else {
            through_us
        };
        if let Some(used) = self.0.get_mut(path) {
            for (end, next) in used.through_us.iter_mut().zip(through_us) {
                *end = next.max(*end);
            }
            return true;
        }
        let Some(stamp) = read_stamp(path) else {
            return false;
        };
        self.0.insert(
            path.to_owned(),
            Source {
                stamp,
                through_us,
                details: details::cached(stamp),
                estimated_audio: asset.kind == AssetKind::Audio && audio::estimated(path),
            },
        );
        true
    }

    // A frame-count check alone cannot detect a shortened source whose
    // last frame gets held under the remainder of the soundtrack.
    pub(super) fn prepare(
        &mut self,
        cancel: &AtomicBool,
        progress: &dyn Fn(u8),
    ) -> Result<u8, VediaError> {
        let ffprobe = resolve_binary("ffprobe").ok_or_else(|| {
            VediaError::new("ffprobe_missing", "找不到媒体检查工具，无法验证视频。")
        })?;
        let mut pending = Vec::new();
        for (path, source) in &mut self.0 {
            if source.through_us.iter().all(|&t| t <= 0) {
                continue;
            }
            if let Some(info) = &source.details {
                Self::check_duration(&ffprobe, path, source, info, cancel)?;
            } else {
                pending.push((path.as_path(), source));
            }
        }
        let total = pending.len();
        let budget = if total >= 8 { 10 } else { 0 };
        let inspect = |(path, source): &mut (&Path, &mut Source)| {
            let info = details::read(&ffprobe, path, source.stamp, cancel)?;
            Self::check_duration(&ffprobe, path, source, &info, cancel)?;
            source.details = Some(info);
            Ok::<_, VediaError>(())
        };
        // At most two cold probes. Keep progress on this thread so
        // cancellation and percentages are ordered even on a fast SSD.
        let mut done = 0;
        for pair in pending.chunks_mut(2) {
            if cancel.load(Ordering::Acquire) {
                return Err(cancelled());
            }
            if let [first, second] = pair {
                std::thread::scope(|scope| {
                    let worker = scope.spawn(|| inspect(first));
                    let other = inspect(second);
                    worker
                        .join()
                        .map_err(|_| VediaError::new("probe_failed", "无法检查素材。"))?
                        .and(other)
                })?;
            } else {
                inspect(&mut pair[0])?;
            }
            done += pair.len();
            if budget > 0 {
                progress((done * budget / total) as u8);
            }
        }
        Ok(budget as u8)
    }

    fn check_duration(
        ffprobe: &Path,
        path: &Path,
        source: &Source,
        info: &details::Details,
        cancel: &AtomicBool,
    ) -> Result<(), VediaError> {
        if let Some(partial) = info.partial {
            if !fs::File::open(path)
                .is_ok_and(|mut file| partial.covers(ffprobe, &mut file, source.through_us, cancel))
            {
                if cancel.load(Ordering::Acquire) {
                    return Err(cancelled());
                }
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                return Err(VediaError::new(
                    "incomplete_video",
                    format!("「{name}」缺少选段需要的画面或声音，原成片已保留。请重新拷贝原片或缩短选段。"),
                ));
            }
        }
        let through = source.through_us[0].max(source.through_us[1]);
        // Allow container timestamps rounded to milliseconds.
        if info.duration_us.saturating_add(1_000) < through {
            if source.estimated_audio {
                let verified = audio::verify_duration(ffprobe, path, cancel);
                if cancel.load(Ordering::Acquire) {
                    return Err(cancelled());
                }
                if let Some(actual) = verified {
                    details::extend_audio(source.stamp, actual);
                    if actual.saturating_add(1_000) >= through {
                        return Ok(());
                    }
                }
            }
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            return Err(VediaError::new(
                "incomplete_video",
                format!("「{name}」的实际时长短于选段，原成片已保留。请检查素材版本或缩短选段。"),
            ));
        }
        Ok(())
    }

    pub(super) fn audio<'a>(
        &mut self,
        source: Option<&'a Asset>,
        label: &str,
        through_us: i64,
    ) -> Result<&'a Asset, VediaError> {
        source
            .filter(|a| a.has_audio && self.include(a, [0, through_us]))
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

    pub(super) fn details(&self, asset: &Asset) -> Option<&details::Details> {
        self.0
            .get(Path::new(&asset.source_path))
            .and_then(|source| source.details.as_ref())
    }

    pub(super) fn verify_inputs<'a>(
        &self,
        inputs: impl Iterator<Item = &'a Asset>,
    ) -> Result<(), VediaError> {
        let mut checked = std::collections::HashSet::new();
        for asset in inputs {
            let path = Path::new(&asset.source_path);
            if !checked.insert(path) {
                continue;
            }
            // A muted voice can still be attached to the assembled shot.
            if let Some(usage) = self.0.get(path) {
                Self::check(path, usage.stamp)?;
            }
        }
        Ok(())
    }

    pub(super) fn verify(&self, cancel: &AtomicBool) -> Result<(), VediaError> {
        for (path, usage) in &self.0 {
            if cancel.load(Ordering::Acquire) {
                return Err(cancelled());
            }
            Self::check(path, usage.stamp)?;
        }
        Ok(())
    }
}
