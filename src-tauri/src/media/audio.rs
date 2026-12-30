//! The editor, waveform and renderer all use the first audio stream. A
//! container can outlast it, while an elementary AAC or MP3 file can have a
//! wildly inaccurate duration estimate based on the bitrate near its start.
use super::{capture, details, resolve_binary, sources, thumbnail};
use crate::error::VediaError;
use serde_json::Value;
use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::Path,
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::Duration,
};

fn micros(frames: u128, rate: u128) -> Option<i64> {
    let n = frames
        .checked_mul(1_000_000)?
        .checked_add(rate / 2)?
        .checked_div(rate)?;
    i64::try_from(n).ok().filter(|&n| n > 0)
}

pub(super) struct Audio {
    pub duration_us: i64,
    pub png: Option<Vec<u8>>,
}

pub(super) fn inspect(
    path: &Path,
    stamp: Option<u64>,
    probe: &Value,
    container_us: i64,
    waveform: bool,
) -> Result<Audio, VediaError> {
    let stream = probe["streams"]
        .as_array()
        .and_then(|streams| {
            streams
                .iter()
                .find(|stream| stream["codec_type"] == "audio")
        })
        .ok_or_else(|| VediaError::new("invalid_media", "音频文件缺少可读取的音轨。"))?;
    let declared = details::duration_us(stream);
    let format = probe["format"]["format_name"]
        .as_str()
        .unwrap_or("")
        .split(',')
        .next()
        .unwrap_or("");
    // MOV stores an edit-list endpoint which can trim a partial final AAC
    // frame. PCM and lossless streams also carry a reliable sample length.
    let clock = if matches!(format, "mov" | "wav" | "flac") {
        declared
    } else {
        None
    };
    // For compressed streams count gapless samples before any rate change,
    // using the very same read that produces the waveform.
    let rate = if clock.is_some() {
        8000
    } else {
        stream["sample_rate"]
            .as_str()
            .and_then(|s| s.parse::<u32>().ok())
            .filter(|&rate| (1..=192000).contains(&rate))
            .unwrap_or(48000)
    };
    // A confirmation still runs ffprobe. Only the sample count from an
    // unchanged compressed file may be reused; thumbnails are never cached here.
    let previous = if waveform {
        None
    } else {
        stamp
            .and_then(details::cached)
            .and_then(|d| d.first_audio_us)
    };
    let decode = || {
        if !waveform && (clock.is_some() || previous.is_some()) {
            return None;
        }
        if !matches!(
            format,
            "mov" | "wav" | "flac" | "mp3" | "aac" | "ogg" | "matroska" | "avi"
        ) {
            return None;
        }
        let mut file = File::open(path).ok()?;
        let cmd = thumbnail::input(&resolve_binary("ffmpeg")?, &mut file, format)?;
        let cancel = AtomicBool::new(false);
        if waveform {
            let (png, frames) = thumbnail::audio(cmd, rate, clock, &cancel)?;
            Some((Some(png), frames))
        } else {
            Some((None, thumbnail::audio_frames(cmd, rate, &cancel)?))
        }
    };
    let (png, measured) = match decode() {
        Some((png, frames)) => (png, micros(u128::from(frames), u128::from(rate))),
        None => (None, None),
    };
    if stamp.is_some() && sources::read_stamp(path) != stamp {
        return Err(VediaError::new(
            "source_changed",
            "读取期间原音频已发生变化，请重新导入。",
        ));
    }
    let duration_us = clock
        .or(previous)
        .or(measured)
        .or(declared)
        .unwrap_or(container_us);
    if let (Some(key), Some(exact)) = (stamp, clock.or(measured)) {
        details::remember_audio(key, exact);
    }
    if let (Some(key), Some(measured)) = (stamp, measured) {
        if matches!(format, "aac" | "mp3") {
            details::extend_audio(key, measured);
        }
    }
    Ok(Audio { duration_us, png })
}

pub(super) fn estimated(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("aac") || ext.eq_ignore_ascii_case("mp3"))
}

// A reopened project may have no cached measurement. If the bitrate estimate
// would reject an edit, count compressed packet ticks, without decoding audio.
// Use the exact packet clock, including MP3 gapless priming and end padding.
pub(super) fn verify_duration(ffprobe: &Path, path: &Path, cancel: &AtomicBool) -> Option<i64> {
    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v", "error", "-threads", "1", "-protocol_whitelist", "file",
        "-format_whitelist", "aac,mp3", "-select_streams", "a:0", "-show_entries",
        "packet=duration:packet_side_data=skip_samples,discard_padding:stream=time_base,sample_rate",
        "-of", "compact", "-i",
    ]).arg(path).stdin(Stdio::null());
    capture::read(cmd, cancel, Duration::from_secs(30), |pipe| {
        packet_duration(BufReader::new(pipe))
    })
}

fn packet_duration(mut input: impl BufRead) -> Option<i64> {
    let mut line = String::with_capacity(160);
    let (mut ticks, mut padding) = (0_u64, 0_u64);
    let mut time_base = None;
    let mut sample_rate = None;
    loop {
        line.clear();
        if input.read_line(&mut line).ok()? == 0 {
            break;
        }
        let mut fields = line.trim().split('|');
        let kind = fields.next()?;
        for field in fields {
            let Some((key, value)) = field.split_once('=') else {
                continue;
            };
            match key.rsplit(':').next()? {
                "duration" if kind == "packet" => ticks = ticks.checked_add(value.parse().ok()?)?,
                "skip_samples" | "discard_padding" => {
                    padding = padding.checked_add(value.parse().ok()?)?
                }
                "time_base" if kind == "stream" => {
                    let (num, den) = value.split_once('/')?;
                    time_base = Some((num.parse::<u32>().ok()?, den.parse::<u32>().ok()?));
                }
                "sample_rate" if kind == "stream" => sample_rate = value.parse::<u32>().ok(),
                _ => {}
            }
        }
    }
    let rate = u128::from(sample_rate?);
    let (num, den) = time_base?;
    let samples = (u128::from(ticks) * u128::from(num) * rate).checked_div(u128::from(den))?;
    micros(samples.checked_sub(u128::from(padding))?, rate)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compressed_packet_clock_subtracts_encoder_delay_and_final_padding() {
        let mp3 = format!(
            "packet|duration=338688|side_datum/skip_samples:skip_samples=1105|discard_padding=0\n{}packet|duration=338688|skip_samples=0|side_datum/skip_samples:discard_padding=191\nstream|sample_rate=48000|time_base=1/14112000\n",
            "packet|duration=338688\n".repeat(46)
        );
        assert_eq!(packet_duration(mp3.as_bytes()), Some(1_125_000));
        let aac = format!(
            "{}stream|sample_rate=48000|time_base=1/28224000\n",
            "packet|duration=602112\n".repeat(470)
        );
        assert_eq!(packet_duration(aac.as_bytes()), Some(10_026_667));
        for invalid in [
            "packet|duration=N/A\nstream|sample_rate=48000|time_base=1/48000",
            "packet|duration=1024\nstream|time_base=1/48000",
            "packet|duration=1024\nstream|sample_rate=48000|time_base=1/0",
            "packet|duration=1024|skip_samples=5000\nstream|sample_rate=48000|time_base=1/48000",
        ] {
            assert_eq!(packet_duration(invalid.as_bytes()), None);
        }
    }
}
