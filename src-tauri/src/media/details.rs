//! Reuse import metadata from this process. No file paths or media bytes
//! are cached here. A new source revision always gets a fresh inspection.
use super::{cancelled, incomplete_video};
use crate::error::VediaError;
use serde_json::Value;
use std::{
    collections::VecDeque,
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

#[derive(Clone)]
pub(super) struct Details {
    pub duration_us: i64,
    pub color_options: Vec<String>,
    pub scale_options: String,
}

static RECENT: Mutex<VecDeque<(u64, Details)>> = Mutex::new(VecDeque::new());

pub(super) fn cached(stamp: u64) -> Option<Details> {
    let recent = RECENT.lock().ok()?;
    recent
        .iter()
        .rev()
        .find(|(key, _)| *key == stamp)
        .map(|(_, details)| details.clone())
}

pub(super) fn remember(stamp: Option<u64>, value: &Value) -> Option<Details> {
    let seconds = value["format"]["duration"].as_str()?.parse::<f64>().ok()?;
    if !seconds.is_finite() || seconds <= 0.0 {
        return None;
    }
    let mut color_options = Vec::new();
    let mut scale_options = String::new();
    if let Some(video) = value["streams"]
        .as_array()
        .and_then(|streams| streams.iter().find(|s| s["codec_type"] == "video"))
    {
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
        duration_us: (seconds * 1_000_000.0).round() as i64,
        color_options,
        scale_options,
    };
    if let (Some(stamp), Ok(mut recent)) = (stamp, RECENT.lock()) {
        if recent.len() == 2048 {
            recent.pop_front();
        }
        recent.push_back((stamp, details.clone()));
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
            "v:0",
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
