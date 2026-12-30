//! Build previews from originals. When archiving, only read from the
//! already authorized file handle, never from a project's thumbnail path.
use super::{capture, geometry, waveform, AssetKind};
use crate::timeutil::us_to_ffmpeg;
use std::{
    fs::{self, File},
    io::{Read, Seek, Write},
    path::Path,
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::{Duration, Instant},
};

const MAX_BITMAP: u64 = 512 * 1024;
const PICTURE_TIMEOUT: Duration = Duration::from_secs(10);

// Cache failure must not discard a valid original or change its duration.
pub(super) fn save(dir: &Path, id: &str, extension: &str, bytes: &[u8]) -> Option<String> {
    fs::create_dir_all(dir).ok()?;
    let path = dir.join(format!("{id}.{extension}"));
    let mut file = File::create_new(&path).ok()?;
    if file.write_all(bytes).is_err() {
        drop(file);
        let _ = fs::remove_file(&path);
        return None;
    }
    Some(path.to_string_lossy().into_owned())
}

// Validate the bounded sidecar output before adding a new media reference.
// A truncated preview is recoverable. An incomplete archive is not.
fn checked_png(data: Vec<u8>, kind: AssetKind) -> Option<Vec<u8>> {
    if data.len() as u64 > MAX_BITMAP {
        return None;
    }
    let mut cursor = std::io::Cursor::new(&data);
    let mut decoder = png::Decoder::new(&mut cursor);
    decoder.set_limits(png::Limits {
        bytes: 2 * 1024 * 1024,
    });
    let header = decoder.read_header_info().ok()?;
    let (w, h) = header.size();
    if header.animation_control.is_some()
        || (kind == AssetKind::Video && w.max(h) > 320)
        || (kind == AssetKind::Audio && (w, h) != (1600, 64))
    {
        return None;
    }
    let mut reader = decoder.read_info().ok()?;
    while reader.next_row().ok()?.is_some() {}
    reader.finish().ok()?;
    (cursor.position() == data.len() as u64).then_some(data)
}

pub(crate) fn generate(
    binary: &Path,
    source: &mut File,
    kind: AssetKind,
    format: &str,
    cancel: &AtomicBool,
) -> Option<Vec<u8>> {
    let input = input(binary, source, format)?;
    match kind {
        AssetKind::Video => {
            let mut cmd = input;
            cmd.args(["-vf", &geometry::preview(320), "-c:v", "png"]);
            checked_png(frame(cmd, cancel, PICTURE_TIMEOUT)?, kind)
        }
        AssetKind::Audio => audio(input, 8000, None, cancel).map(|(png, _)| png),
        AssetKind::Image => None,
    }
}

pub(super) fn input(binary: &Path, source: &mut File, format: &str) -> Option<Command> {
    source.rewind().ok()?;
    let mut cmd = Command::new(binary);
    // Unlike pipe:, fd: preserves seeking for a MOV with the index at EOF.
    // The fixed demuxer and protocol allowlist exclude nested URLs and paths.
    cmd.args([
        "-v",
        "error",
        "-nostdin",
        "-xerror",
        "-max_alloc",
        "134217728",
        "-threads",
        "1",
        "-filter_threads",
        "1",
        "-max_pixels",
        "67108864",
        "-protocol_whitelist",
        "fd",
        "-f",
        format,
    ]);
    if format == "mov" {
        cmd.args(["-enable_drefs", "0", "-use_absolute_path", "0"]);
    }
    cmd.args(["-fd", "0", "-i", "fd:"]);
    cmd.stdin(Stdio::from(source.try_clone().ok()?));
    Some(cmd)
}

fn frame(mut cmd: Command, cancel: &AtomicBool, timeout: Duration) -> Option<Vec<u8>> {
    cmd.args([
        "-map",
        "0:V:0",
        "-frames:v",
        "1",
        "-threads",
        "1",
        "-f",
        "image2pipe",
        "pipe:1",
    ]);
    capture::read(cmd, cancel, timeout, |output| {
        let mut data = Vec::new();
        output.take(MAX_BITMAP + 1).read_to_end(&mut data).ok()?;
        (data.len() as u64 <= MAX_BITMAP).then_some(data)
    })
}

// Seek within the selected picture track. An audio tail can outlast the
// video, and some containers don't declare a duration for each stream.
pub(super) fn poster(binary: &Path, source: &Path, picture_us: i64) -> Option<Vec<u8>> {
    let started = Instant::now();
    let cancel = AtomicBool::new(false);
    let attempt = |at| {
        let remaining = PICTURE_TIMEOUT.checked_sub(started.elapsed())?;
        let mut cmd = Command::new(binary);
        cmd.args([
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-protocol_whitelist",
            "file",
        ]);
        if at > 0 {
            cmd.args(["-ss", &us_to_ffmpeg(at)]);
        }
        cmd.arg("-i")
            .arg(source)
            .args(["-vf", &geometry::preview(360), "-c:v", "mjpeg", "-q:v", "5"])
            .stdin(Stdio::null());
        let data = frame(cmd, &cancel, remaining)?;
        (data.starts_with(b"\xff\xd8") && data.ends_with(b"\xff\xd9")).then_some(data)
    };
    let seek = (picture_us / 5).min(1_000_000);
    attempt(seek).or_else(|| if seek > 0 { attempt(0) } else { None })
}

// One decode supplies both the complete waveform and a sample count. Respect
// a MOV edit list's endpoint rather than displaying AAC padding as content.
pub(super) fn audio(
    cmd: Command,
    rate: u32,
    end_us: Option<i64>,
    cancel: &AtomicBool,
) -> Option<(Vec<u8>, u64)> {
    let cmd = pcm(cmd, rate, end_us);
    capture::read(cmd, cancel, Duration::from_secs(30), |output| {
        let (png, frames) = waveform::render(output, cancel)?;
        Some((checked_png(png, AssetKind::Audio)?, frames))
    })
}

// A cold metadata-only check of a compressed source may still need its real
// decoded duration. Count stereo s16 frames without building a bitmap.
pub(super) fn audio_frames(cmd: Command, rate: u32, cancel: &AtomicBool) -> Option<u64> {
    let cmd = pcm(cmd, rate, None);
    capture::read(cmd, cancel, Duration::from_secs(30), |mut output| {
        let bytes = std::io::copy(&mut output, &mut std::io::sink()).ok()?;
        (bytes > 0 && bytes.is_multiple_of(4)).then_some(bytes / 4)
    })
}

fn pcm(mut cmd: Command, rate: u32, end_us: Option<i64>) -> Command {
    cmd.args(["-map", "0:a:0"]);
    if let Some(end) = end_us {
        cmd.args(["-af", &format!("atrim=end={}", us_to_ffmpeg(end))]);
    }
    cmd.args([
        "-ac",
        "2",
        "-ar",
        &rate.to_string(),
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
        "pipe:1",
    ]);
    cmd
}
