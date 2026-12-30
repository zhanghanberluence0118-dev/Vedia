//! Reuse import metadata from this process. No file paths or media bytes
//! are cached here. A new source revision always gets a fresh inspection.
use super::{cancelled, incomplete_video};
use crate::error::VediaError;
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    io::Read,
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
    pub camera_audio: Option<CameraAudio>,
    pub partial: Option<super::partial::Partial>,
    pub color_options: Vec<String>,
    pub scale_options: String,
}

/// Timing of the first camera mic on the container clock. A MOV may also
/// have an earlier second track, and a Matroska start time can be negative.
#[derive(Clone, Copy)]
pub(super) struct CameraAudio {
    start_us: i64,
    end_us: Option<i64>,
}

impl CameraAudio {
    fn from_probe(value: &Value) -> Option<Self> {
        super::geometry::video_stream(value)?;
        let audio = value["streams"]
            .as_array()?
            .iter()
            .find(|s| s["codec_type"] == "audio")?;
        let start_us = start_us(audio)?.saturating_sub(start_us(&value["format"])?);
        // AAC decoding may produce an entire last coded packet even where
        // the MOV edit list ends partway through it.
        let end_us = duration_us(audio)
            .and_then(|d| d.checked_add(start_us))
            .filter(|&d| d > 0);
        Some(Self { start_us, end_us })
    }

    pub(super) fn end(self, trim_out: i64) -> i64 {
        self.end_us.map_or(trim_out, |time| time.min(trim_out))
    }

    pub(super) fn filters(self, trim_in: i64, rate: u32) -> String {
        // Resampling relative to the requested trim (rather than the first
        // packet) preserves sub-frame delays, decoder priming and preroll.
        // swresample buffers a leading gap. Move whole seconds to an equal
        // delay on all channels, which FFmpeg streams as silence instead.
        let seconds = self.start_us.saturating_sub(trim_in).max(0) / 1_000_000;
        let origin = crate::timeutil::us_to_ffmpeg(trim_in.saturating_add(seconds * 1_000_000));
        let mut filter = format!("asetpts=PTS-round({origin}/TB),aresample={rate}:first_pts=0");
        if seconds > 0 {
            let samples = i128::from(seconds) * i128::from(rate);
            filter.push_str(&format!(",adelay={samples}S:all=1"));
        }
        filter
    }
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

pub(super) fn start_us(record: &Value) -> Option<i64> {
    let seconds = record["start_time"].as_str()?.parse::<f64>().ok()?;
    seconds
        .is_finite()
        .then(|| (seconds * 1_000_000.).round() as i64)
}

pub(super) fn duration_us(record: &Value) -> Option<i64> {
    let seconds = record["duration"].as_str()?.parse::<f64>().ok()?;
    (seconds.is_finite() && seconds > 0.0).then(|| (seconds * 1_000_000.0).round() as i64)
}

pub(super) fn remember(stamp: Option<u64>, source: &Path, value: &Value) -> Option<Details> {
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
        camera_audio: CameraAudio::from_probe(value),
        partial: stamp
            .and_then(cached)
            .map(|old| old.partial)
            .unwrap_or_else(|| super::partial::Partial::from_path(source, value)),
        color_options,
        scale_options,
    };
    if let (Some(stamp), Ok(mut recent)) = (stamp, RECENT.lock()) {
        recent.remember(stamp, details.clone());
    }
    Some(details)
}

fn inspect(
    ffprobe: &Path,
    source: &Path,
    stamp: u64,
    cancel: &AtomicBool,
    preview: bool,
) -> Result<Details, VediaError> {
    // Keep stream order and dispositions for V:0 / a:0, without arbitrary
    // tags or frames. Drain the pipe while checking timeout and cancellation.
    let mut command = Command::new(ffprobe);
    command.args([
        "-v",
        "error",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
    ]);
    if preview {
        command.args(["-format_whitelist", "mov,matroska,webm,avi"]);
    }
    command
        .args([
            "-show_entries",
            concat!(
                "stream=codec_type,start_time,duration,color_range,color_space,color_transfer,color_primaries:",
                "stream_disposition=attached_pic,timed_thumbnails,still_image:format=start_time,duration"
            ),
            "-of", "json", "-i",
        ])
        .arg(source)
        .stdin(Stdio::null());
    let value = super::capture::read(command, cancel, Duration::from_secs(30), |pipe| {
        serde_json::from_reader(pipe.take(1024 * 1024)).ok()
    });
    if cancel.load(Ordering::Acquire) {
        return Err(cancelled());
    }
    remember(Some(stamp), source, &value.ok_or_else(incomplete_video)?).ok_or_else(incomplete_video)
}

pub(super) fn read(
    ffprobe: &Path,
    source: &Path,
    stamp: u64,
    cancel: &AtomicBool,
) -> Result<Details, VediaError> {
    inspect(ffprobe, source, stamp, cancel, false)
}

pub(crate) fn proxy_audio_filter(
    ffprobe: &Path,
    source: &Path,
    cancel: &AtomicBool,
) -> Result<Option<String>, VediaError> {
    let Some(info) = super::sources::read_stamp(source).and_then(|stamp| {
        cached(stamp).or_else(|| inspect(ffprobe, source, stamp, cancel, true).ok())
    }) else {
        return Ok(None);
    };
    if info.partial.is_some() {
        return Err(VediaError::new(
            "preview_failed",
            "原片尚未复制完整，请核对文件后重试。",
        ));
    }
    let Some(clock) = info.camera_audio else {
        return Ok(None);
    };
    let timing = clock.filters(0, 48_000);
    Ok(Some(match clock.end_us {
        Some(us) => format!("atrim=end={},{timing}", crate::timeutil::us_to_ffmpeg(us)),
        None => timing,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(size: usize) -> Details {
        Details {
            duration_us: 1_234_567,
            first_audio_us: Some(999_000),
            camera_audio: None,
            partial: None,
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
            &path,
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
