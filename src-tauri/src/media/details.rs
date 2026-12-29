//! Reuse import metadata from this process. No file paths or media bytes
//! are cached here. A new source revision always gets a fresh inspection.
use super::{cancelled, incomplete_video};
use crate::error::VediaError;
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    time::Duration,
};

#[derive(Clone)]
pub(super) struct Details {
    pub duration_us: i64,
    // Import's first-track clock can be shorter than the container. Keep
    // it separate from the span used to validate older projects on export.
    pub first_audio_us: Option<i64>,
    pub color_options: Vec<String>,
    pub scale_options: String,
}

// Even when the same take appears on many tracks or is imported repeatedly,
// its file revision needs just one entry. Bound both record count and retained
// metadata, and never cache a media path or any decoded pixels.
const MAX_RECORDS: usize = 16_384;
const MAX_METADATA: usize = 8 * 1024 * 1024;
static RECENT: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);

impl Details {
    fn retained(&self) -> usize {
        std::mem::size_of::<Self>()
            + self.scale_options.capacity()
            + self.color_options.capacity() * std::mem::size_of::<String>()
            + self
                .color_options
                .iter()
                .map(String::capacity)
                .sum::<usize>()
    }
}

#[derive(Default)]
struct Cache {
    entries: HashMap<u64, Details>,
    order: VecDeque<u64>,
    bytes: usize,
}

impl Cache {
    fn remember(&mut self, stamp: u64, details: Details) {
        let bytes = details.retained();
        if bytes > MAX_METADATA || self.entries.contains_key(&stamp) {
            return;
        }
        while self.entries.len() >= MAX_RECORDS || self.bytes + bytes > MAX_METADATA {
            let Some(oldest) = self.order.pop_front() else {
                return;
            };
            if let Some(removed) = self.entries.remove(&oldest) {
                self.bytes -= removed.retained();
            }
        }
        self.bytes += bytes;
        self.order.push_back(stamp);
        self.entries.insert(stamp, details);
    }
}

pub(super) fn cached(stamp: u64) -> Option<Details> {
    RECENT.lock().ok()?.entries.get(&stamp).cloned()
}

pub(super) fn remember_audio(stamp: u64, duration_us: i64) {
    if let Ok(mut cache) = RECENT.lock() {
        if let Some(entry) = cache.entries.get_mut(&stamp) {
            entry.first_audio_us = Some(duration_us);
        }
    }
}

// Existing projects can contain the older container duration. Keep their
// preflight behaviour and record a longer verified span when the container
// underestimated a new raw audio import. Never change stored project data.
pub(super) fn extend_audio(stamp: u64, measured_us: i64) {
    if let Ok(mut cache) = RECENT.lock() {
        if let Some(entry) = cache.entries.get_mut(&stamp) {
            entry.duration_us = entry.duration_us.max(measured_us);
        }
    }
}

pub(super) fn duration_us(record: &Value) -> Option<i64> {
    let seconds = record["duration"].as_str()?.parse::<f64>().ok()?;
    (seconds.is_finite() && seconds > 0.0).then(|| (seconds * 1_000_000.0).round() as i64)
}

pub(super) fn remember(stamp: Option<u64>, value: &Value) -> Option<Details> {
    let duration_us = duration_us(&value["format"])?;
    let mut color_options = Vec::new();
    let mut scale_options = String::new();
    if let Some(video) = super::geometry::video_stream(value) {
        for (field, option) in [
            ("color_range", "-color_range"),
            ("color_space", "-colorspace"),
            ("color_transfer", "-color_trc"),
            ("color_primaries", "-color_primaries"),
        ] {
            let Some(tag) = video[field].as_str() else {
                continue;
            };
            scale_options.push_str(match (field, tag) {
                ("color_range", "pc") => ":out_range=pc",
                ("color_range", "tv") => ":out_range=tv",
                ("color_space", "bt709") => ":out_color_matrix=bt709",
                ("color_space", "smpte170m" | "bt470bg") => ":out_color_matrix=bt601",
                ("color_space", "smpte240m") => ":out_color_matrix=smpte240m",
                ("color_space", "fcc") => ":out_color_matrix=fcc",
                ("color_space", "bt2020nc") => ":out_color_matrix=bt2020",
                _ => "",
            });
            if !matches!(tag, "unknown" | "reserved" | "unspecified" | "gbr" | "rgb") {
                color_options.extend([option.to_owned(), tag.to_owned()]);
            }
        }
    }
    let details = Details {
        duration_us,
        first_audio_us: None,
        color_options,
        scale_options,
    };
    if let (Some(stamp), Ok(mut recent)) = (stamp, RECENT.lock()) {
        recent.remember(stamp, details.clone());
    }
    Some(details)
}

pub(super) fn read(
    ffprobe: &Path,
    source: &Path,
    stamp: u64,
    cancel: &AtomicBool,
) -> Result<Details, VediaError> {
    // Select only bounded scalar fields from one stream. No tags or frame
    // dump can fill the pipe while the cancellation loop waits.
    let mut child = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file",
            "-select_streams",
            "V:0",
            "-show_entries",
            "stream=codec_type,color_range,color_space,color_transfer,color_primaries:format=duration",
            "-of",
            "json",
            "-i",
        ])
        .arg(source)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| VediaError::io("检查原片", error))?;
    loop {
        if cancel.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(cancelled());
        }
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(VediaError::io("检查原片", error));
            }
        }
    }
    let output = child
        .wait_with_output()
        .map_err(|error| VediaError::io("检查原片", error))?;
    if !output.status.success() {
        return Err(incomplete_video());
    }
    let json: Value = serde_json::from_slice(&output.stdout).map_err(|_| incomplete_video())?;
    remember(Some(stamp), &json).ok_or_else(incomplete_video)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(size: usize) -> Details {
        Details {
            duration_us: 1_234_567,
            first_audio_us: Some(999_000),
            color_options: vec!["-color_range".into(), "tv".into()],
            scale_options: "x".repeat(size),
        }
    }

    #[test]
    fn repeated_imports_share_one_slot_and_the_oldest_revision_expires_at_capacity() {
        let mut cache = Cache::default();
        for stamp in 0..MAX_RECORDS as u64 {
            cache.remember(stamp, entry(10));
        }
        let retained = cache.bytes;
        for stamp in 0..2400 {
            cache.remember(stamp, entry(10));
            assert!(cache.entries.contains_key(&stamp));
        }
        assert_eq!(cache.entries.len(), MAX_RECORDS);
        assert_eq!(cache.order.len(), MAX_RECORDS);
        assert_eq!(cache.bytes, retained);
        assert_eq!(cache.entries[&0].first_audio_us, Some(999_000));
        cache.remember(MAX_RECORDS as u64, entry(10));
        assert!(!cache.entries.contains_key(&0));
        assert_eq!(cache.entries.len(), MAX_RECORDS);
        let mut fresh = entry(10);
        fresh.first_audio_us = None;
        cache.remember(0, fresh);
        assert_eq!(cache.entries[&0].first_audio_us, None);
    }

    #[cfg(unix)]
    #[test]
    fn same_name_length_and_modification_time_do_not_match_a_replaced_source() {
        use crate::{media::sources::read_stamp, timeutil::new_id};
        use std::fs;
        let dir = std::env::temp_dir().join(format!("vedia-revision-{}", new_id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("原片.mp4");
        let replacement = dir.join("替换.mp4");
        fs::write(&path, b"first").unwrap();
        let modified = path.metadata().unwrap().modified().unwrap();
        let original = read_stamp(&path).unwrap();
        remember(
            Some(original),
            &serde_json::json!({"format":{"duration":"2"}}),
        )
        .unwrap();
        remember_audio(original, 1_234_567);
        let previous = cached(original).unwrap();
        assert_eq!(previous.duration_us, 2_000_000);
        assert_eq!(previous.first_audio_us, Some(1_234_567));
        fs::write(&replacement, b"other").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&replacement)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        fs::rename(&replacement, &path).unwrap();
        let current = read_stamp(&path).unwrap();
        assert_ne!(original, current);
        assert!(cached(current).is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn bounds_metadata_even_when_entries_are_unusually_large() {
        let mut cache = Cache::default();
        for stamp in 0..128 {
            cache.remember(stamp, entry(128 * 1024));
            assert!(cache.bytes <= MAX_METADATA);
        }
        assert!(!cache.entries.contains_key(&0));
        assert!(cache.entries.contains_key(&127));
        assert_eq!(
            cache.bytes,
            cache.entries.values().map(Details::retained).sum::<usize>()
        );
    }
}
