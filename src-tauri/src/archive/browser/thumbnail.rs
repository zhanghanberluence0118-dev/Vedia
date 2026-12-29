//! Derive previews only from an already authorized, open original. Never
//! read a thumbnail path found in the project, even if it exists locally.
use super::{waveform, AssetKind};
use crate::media::geometry;
use std::{
    fs::File,
    io::{Read, Seek},
    path::Path,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

const MAX_PNG: u64 = 512 * 1024;

// Validate the bounded sidecar output before adding a new media reference.
// A truncated preview is recoverable. An incomplete archive is not.
fn checked_png(data: Vec<u8>, kind: AssetKind) -> Option<Vec<u8>> {
    if data.len() as u64 > MAX_PNG {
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

pub(super) fn generate(
    binary: &Path,
    source: &mut File,
    kind: AssetKind,
    format: &str,
    cancel: &AtomicBool,
) -> Option<Vec<u8>> {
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
    let timeout = match kind {
        AssetKind::Video => {
            cmd.args([
                "-map",
                "0:V:0",
                "-vf",
                &geometry::preview(320),
                "-frames:v",
                "1",
                "-c:v",
                "png",
                "-threads",
                "1",
                "-f",
                "image2pipe",
                "pipe:1",
            ]);
            Duration::from_secs(10)
        }
        AssetKind::Audio => {
            cmd.args([
                "-map",
                "0:a:0",
                "-ac",
                "2",
                "-ar",
                "8000",
                "-c:a",
                "pcm_s16le",
                "-f",
                "s16le",
                "pipe:1",
            ]);
            Duration::from_secs(30)
        }
        AssetKind::Image => return None,
    };
    let mut child = cmd
        .stdin(Stdio::from(source.try_clone().ok()?))
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let started = Instant::now();
    thread::scope(|scope| {
        // Drain the small bounded output while polling cancellation. Never
        // leave a sidecar waiting on a full pipe after an aborted transfer.
        let mut reader = thread::Builder::new()
            .spawn_scoped(scope, {
                let output = child.stdout.take();
                move || {
                    let png = if kind == AssetKind::Audio {
                        waveform::render(output?, cancel)?
                    } else {
                        let mut data = Vec::new();
                        output?.take(MAX_PNG + 1).read_to_end(&mut data).ok()?;
                        data
                    };
                    checked_png(png, kind)
                }
            })
            .ok();
        while reader.is_some() && !cancel.load(Ordering::Acquire) && started.elapsed() < timeout {
            match child.try_wait() {
                Ok(Some(status)) => {
                    return if status.success() {
                        reader.take()?.join().ok()?
                    } else {
                        None
                    }
                }
                Ok(None) => thread::sleep(Duration::from_millis(12)),
                Err(_) => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        None
    })
}
