mod audio;
mod batches;
mod capture;
mod delivery;
mod details;
mod encoder;
mod finish;
pub(crate) mod geometry;
mod graph;
pub(crate) mod interchange;
mod mix;
mod partial;
mod sources;
#[cfg(any(feature = "desktop", test))]
pub(crate) mod still;
pub(crate) mod thumbnail;
mod waveform;

pub(crate) use delivery::publish_new;
pub(crate) use details::proxy_audio_filter;
pub(crate) use encoder::{with_encoder, H264Encoder};
pub use mix::{analyze_mix, MixAnalysis};
pub(crate) use sources::source_stamp;

use crate::error::VediaError;
use crate::model::{AssembledShot, Asset, AssetKind, Project};
use crate::timeutil::new_id;
use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
pub struct ToolchainStatus {
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub video_encoder: String,
    pub hardware_accelerated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Mp4ExportResult {
    pub output_path: String,
    pub srt_path: Option<String>,
    pub encoder_used: String,
    pub duration_us: i64,
}

pub(crate) struct EncodedVideo {
    pub width: u32,
    pub height: u32,
    pub frames: u64,
    audio_rate: Option<u32>,
    audio_duration_us: Option<i64>,
}

fn incomplete_video() -> VediaError {
    VediaError::new(
        "incomplete_video",
        "生成的视频不完整，原文件已保留。请检查原片是否被替换或裁短，再试一次。",
    )
}

/// Read the MP4 sample table without decoding a second time. FFmpeg can exit
/// successfully with just the audio bed when the source no longer covers a trim.
pub(crate) fn inspect_mp4(path: &Path) -> Result<EncodedVideo, VediaError> {
    #[derive(serde::Deserialize)]
    struct Stream {
        codec_type: String,
        codec_name: String,
        width: Option<u32>,
        height: Option<u32>,
        nb_frames: Option<String>,
        sample_rate: Option<String>,
        duration: Option<String>,
    }
    #[derive(serde::Deserialize)]
    struct Probe {
        streams: Vec<Stream>,
    }
    let ffprobe = resolve_binary("ffprobe")
        .ok_or_else(|| VediaError::new("ffprobe_missing", "找不到媒体检查工具，无法验证视频。"))?;
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,nb_frames,sample_rate,duration",
            "-of",
            "json",
            "-i",
        ])
        .arg(path)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| VediaError::io("检查视频", e))?;
    if !output.status.success() {
        return Err(incomplete_video());
    }
    let probe: Probe = serde_json::from_slice(&output.stdout).map_err(|_| incomplete_video())?;
    let frames = |stream: &Stream| {
        stream
            .nb_frames
            .as_deref()
            .and_then(|n| n.parse::<u64>().ok())
            .unwrap_or(0)
    };
    let video = probe
        .streams
        .iter()
        .find(|s| s.codec_type == "video" && s.codec_name == "h264" && frames(s) > 0)
        .ok_or_else(incomplete_video)?;
    let audio = probe.streams.iter().find(|s| s.codec_type == "audio");
    if audio.is_some_and(|s| s.codec_name != "aac" || frames(s) == 0) {
        return Err(incomplete_video());
    }
    Ok(EncodedVideo {
        width: video.width.ok_or_else(incomplete_video)?,
        height: video.height.ok_or_else(incomplete_video)?,
        frames: frames(video),
        audio_rate: audio
            .and_then(|s| s.sample_rate.as_deref())
            .and_then(|r| r.parse().ok()),
        audio_duration_us: audio
            .and_then(|s| s.duration.as_deref())
            .and_then(|d| d.parse::<f64>().ok())
            .filter(|s| s.is_finite() && *s > 0.0)
            .map(|s| (s * 1_000_000.0).round() as i64),
    })
}

fn binary_file_names(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        if name.to_ascii_lowercase().ends_with(".exe") {
            vec![name.to_string()]
        } else {
            vec![format!("{name}.exe"), name.to_string()]
        }
    }
    #[cfg(not(windows))]
    {
        vec![name.to_string()]
    }
}

fn find_named(dir: &Path, name: &str) -> Option<PathBuf> {
    for file_name in binary_file_names(name) {
        let direct = dir.join(&file_name);
        if direct.is_file() {
            return Some(direct);
        }
    }
    None
}

fn find_in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    if let Some(found) = find_named(dir, name) {
        return Some(found);
    }
    // Dev mode sidecar with target triple, e.g. ffmpeg-x86_64-pc-windows-msvc.exe
    if let Ok(entries) = fs::read_dir(dir) {
        let prefix = format!("{name}-");
        for entry in entries.flatten() {
            let fname = entry.file_name();
            let s = fname.to_string_lossy();
            if s.starts_with(&prefix) && entry.path().is_file() {
                return Some(entry.path());
            }
        }
    }
    None
}

/// Locate bundled sidecar binary first (inside `.app/Contents/MacOS/` or next to
/// the Windows executable), then fall back to PATH.
pub fn resolve_binary(name: &str) -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if let Some(found) = find_in_dir(dir, name) {
                return Some(found);
            }
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            if let Some(found) = find_named(&dir, name) {
                return Some(found);
            }
        }
    }
    for prefix in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        if let Some(found) = find_named(Path::new(prefix), name) {
            return Some(found);
        }
    }
    None
}

pub fn detect_toolchain() -> ToolchainStatus {
    let ffmpeg = resolve_binary("ffmpeg");
    let ffprobe = resolve_binary("ffprobe");
    let encoder = ffmpeg
        .as_deref()
        .and_then(|ffmpeg| encoder::available(ffmpeg).into_iter().next());
    ToolchainStatus {
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().into_owned()),
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().into_owned()),
        video_encoder: encoder.map_or("不可用", H264Encoder::name).to_owned(),
        hardware_accelerated: encoder.is_some_and(H264Encoder::hardware),
    }
}

pub fn infer_kind(path: &Path) -> AssetKind {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp3" | "wav" | "aac" | "m4a" | "flac" | "ogg" | "opus" => AssetKind::Audio,
        "png" | "jpg" | "jpeg" | "webp" | "bmp" => AssetKind::Image,
        _ => AssetKind::Video,
    }
}

/// Zero-copy probe: inspects media in place without duplicating the source file.
/// Store a small video poster or audio waveform in the thumbnail cache.
pub fn probe_asset(source_path: &Path, thumb_cache_dir: &Path) -> Result<Asset, VediaError> {
    probe(source_path, Some(thumb_cache_dir))
}

/// Recheck a folder import before committing it. Read the current streams
/// again, but do not generate or persist another poster or waveform.
pub fn probe_asset_metadata(source_path: &Path) -> Result<Asset, VediaError> {
    probe(source_path, None)
}

fn probe(source_path: &Path, thumb_cache_dir: Option<&Path>) -> Result<Asset, VediaError> {
    if !source_path.is_file() {
        return Err(VediaError::new(
            "file_not_found",
            format!("找不到本地文件：{}", source_path.display()),
        ));
    }
    let kind = infer_kind(source_path);
    let file_name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("untitled")
        .to_string();
    let asset_id = new_id();

    let mut duration_us: i64 = if kind == AssetKind::Image {
        3_000_000
    } else {
        0
    };
    let mut width: Option<u32> = None;
    let mut height: Option<u32> = None;
    let mut has_audio = false;
    let mut wave = None;
    let mut picture_us = None;

    if let Some(ffprobe) = resolve_binary("ffprobe") {
        let stamp = sources::read_stamp(source_path);
        let mut probe = Command::new(&ffprobe);
        let mut fields = concat!(
            "format=start_time,duration:stream=codec_type,start_time,duration,width,height,sample_aspect_ratio,",
            "color_range,color_space,color_transfer,color_primaries:",
            "stream_disposition=attached_pic,timed_thumbnails,still_image:stream_side_data=rotation"
        )
        .to_owned();
        if kind == AssetKind::Audio {
            fields.push_str(":format=format_name:stream=sample_rate");
        }
        if kind == AssetKind::Image {
            // JPEG orientation is frame metadata. Don't decode any video
            // frames (or a complete image sequence) during import.
            probe.args(["-read_intervals", "%+#1"]);
            fields.push_str(":frame_side_data=rotation");
        }
        let output = probe
            .args([
                "-v",
                "quiet",
                "-threads",
                "1",
                "-of",
                "json",
                "-show_entries",
                &fields,
                "-i",
            ])
            .arg(source_path)
            .stdin(Stdio::null())
            .output();
        if let Ok(out) = output {
            if out.status.success() {
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(details) = details::remember(stamp, source_path, &json) {
                        if details.duration_us > 50_000 {
                            duration_us = details.duration_us;
                        }
                    }
                    has_audio = json["streams"].as_array().is_some_and(|streams| {
                        streams.iter().any(|stream| stream["codec_type"] == "audio")
                    });
                    if kind == AssetKind::Audio && has_audio {
                        let inspected = audio::inspect(
                            source_path,
                            stamp,
                            &json,
                            duration_us,
                            thumb_cache_dir.is_some(),
                        )?;
                        duration_us = inspected.duration_us;
                        wave = inspected.png;
                    } else if kind == AssetKind::Video {
                        // Only the poster seek uses this clock. Video edits
                        // still use the duration of the complete container.
                        picture_us = geometry::video_stream(&json).and_then(details::duration_us);
                    }
                    if let Some((w, h)) = geometry::display_size(&json, kind) {
                        width = Some(w);
                        height = Some(h);
                    }
                }
            }
        }
    }

    let valid_stream = match kind {
        AssetKind::Audio => has_audio,
        _ => width.is_some() && height.is_some(),
    };
    if !valid_stream || duration_us < 100_000 {
        return Err(VediaError::new(
            "invalid_media",
            format!("无法读取 {file_name}，请检查文件格式、时长（至少 0.1 秒）和 ffprobe。"),
        ));
    }

    let thumbnail_path = thumb_cache_dir.and_then(|thumb_cache_dir| match kind {
        AssetKind::Image => Some(source_path.to_string_lossy().into_owned()),
        AssetKind::Video => {
            let span = picture_us.unwrap_or(duration_us).min(duration_us);
            resolve_binary("ffmpeg")
                .and_then(|binary| thumbnail::poster(&binary, source_path, span))
                .and_then(|bytes| thumbnail::save(thumb_cache_dir, &asset_id, "jpg", &bytes))
        }
        AssetKind::Audio => {
            wave.and_then(|bytes| thumbnail::save(thumb_cache_dir, &asset_id, "png", &bytes))
        }
    });

    Ok(Asset {
        id: asset_id,
        source_path: source_path.to_string_lossy().into_owned(),
        file_name,
        kind,
        duration_us,
        width,
        height,
        has_audio,
        thumbnail_path,
    })
}

/// Export active episode directly to H.264 MP4 (+ sidecar SRT subtitles).
/// Uses Apple VideoToolbox hardware acceleration on macOS when available.
pub fn export_mp4(project: &Project, output_path: &Path) -> Result<Mp4ExportResult, VediaError> {
    render_mp4(project, output_path, &AtomicBool::new(false), |_| {})
}

pub fn render_mp4(
    project: &Project,
    output_path: &Path,
    cancel: &AtomicBool,
    progress: impl Fn(u8) + Sync,
) -> Result<Mp4ExportResult, VediaError> {
    render_mp4_range(project, output_path, None, cancel, progress)
}

#[derive(Debug, Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderRange {
    pub start_us: i64,
    pub end_us: i64,
}

pub fn render_mp4_range(
    project: &Project,
    output_path: &Path,
    range: Option<RenderRange>,
    cancel: &AtomicBool,
    progress: impl Fn(u8) + Sync,
) -> Result<Mp4ExportResult, VediaError> {
    if cancel.load(Ordering::Acquire) {
        return Err(cancelled());
    }
    if !output_path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4"))
    {
        return Err(VediaError::new(
            "invalid_output",
            "请选择以 .mp4 结尾的导出文件名。",
        ));
    }
    let ffmpeg = resolve_binary("ffmpeg").ok_or_else(|| {
        VediaError::new("ffmpeg_missing", "找不到内置或系统 FFmpeg，无法导出 MP4。")
    })?;
    // Reject an impossible marked range before touching the destination lock.
    // Parallel exports spawn FFmpeg, and fork can briefly inherit another
    // thread's flock until exec closes it.
    let mut plan = graph::Plan::new(project, range)?;
    let target = delivery::Target::prepare(project, output_path)?;
    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent).map_err(|e| VediaError::io("创建导出目录", e))?;
    }
    let stage = output_path.with_file_name(format!(".vedia-{}.mp4", new_id()));
    let reported = AtomicU8::new(0);
    let report = |pct| {
        if reported.fetch_max(pct, Ordering::Relaxed) < pct {
            progress(pct);
        }
    };
    let reserved = plan.sources.prepare(cancel, &report)?;
    let encoding =
        |pct: u8| report(reserved + (u16::from(pct) * u16::from(100 - reserved) / 100) as u8);
    let encoder = with_encoder(&ffmpeg, &stage, |encoder| {
        let render = batches::Renderer {
            plan: &plan,
            ffmpeg: &ffmpeg,
            stage: &stage,
            encoder,
            cancel,
            progress: &encoding,
        };
        render.check()?;
        render.run()?;
        render.check()?;
        let encoded = inspect_mp4(&stage)?;
        // Allow one AAC packet plus rounding to the MP4 movie timescale.
        let rate = plan.settings.audio_sample_rate;
        let tolerance = 1_024_000_000 / u64::from(rate.max(1)) + 1_000;
        if encoded.audio_rate != Some(rate)
            || !encoded
                .audio_duration_us
                .is_some_and(|us| us.abs_diff(plan.duration()) <= tolerance)
            || (encoded.width, encoded.height) != (plan.settings.width, plan.settings.height)
            || i128::from(encoded.frames) != plan.frames
        {
            return Err(incomplete_video());
        }
        // A delayed write error must leave the previous delivery intact.
        fs::File::options()
            .write(true)
            .open(&stage)
            .and_then(|file| file.sync_all())
            .map_err(batches::scratch_error)?;
        render.check()?;
        plan.sources.verify(cancel)?;
        target.check(cancel)
    })?;
    if project.settings.burn_subtitles {
        let _ = burn_sidecar(&ffmpeg, &stage, &plan.shots, project, cancel);
    }
    let sidecar = crate::documents::with_sidecar(output_path, &plan.shots, Some(project), || {
        target.publish(&stage, cancel)
    });
    if sidecar.is_err() {
        let _ = fs::remove_file(&stage);
    }
    let srt_path = sidecar?;
    progress(100);
    Ok(Mp4ExportResult {
        output_path: output_path.to_string_lossy().into_owned(),
        srt_path,
        encoder_used: encoder.name().to_owned(),
        duration_us: plan.duration(),
    })
}

fn cancelled() -> VediaError {
    VediaError::new("cancelled", "已取消导出，原文件未更改。")
}

/// Optional burn-in. Missing libass or a failed overlay leaves the hard picture
/// untouched so sidecar SRT delivery still succeeds.
fn burn_sidecar(
    ffmpeg: &Path,
    stage: &Path,
    shots: &[AssembledShot],
    project: &Project,
    cancel: &AtomicBool,
) -> Result<(), VediaError> {
    let text = crate::documents::subtitle_text(shots);
    if text.is_empty() {
        return Ok(());
    }
    let srt = stage.with_extension("srt");
    fs::write(&srt, text).map_err(|e| VediaError::io("写入烧录字幕", e))?;
    let burned = stage.with_file_name(format!(".vedia-burn-{}.mp4", new_id()));
    let style = match project.settings.caption_style() {
        "vertical_stroke" => "FontSize=28,Outline=3,PrimaryColour=&H00FFFFFF,OutlineColour=&H00111111",
        "cinema_bottom" => "FontSize=16,Outline=1,PrimaryColour=&H00EAF1F4,OutlineColour=&H00000000",
        "high_contrast" => "FontSize=22,BorderStyle=3,PrimaryColour=&H00111111,BackColour=&H00F4F7F7",
        _ => "FontSize=20,Outline=2,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000",
    };
    let escaped = srt
        .to_string_lossy()
        .replace('\\', "\\\\")
        .replace(':', "\\:")
        .replace('\'', "\\'");
    let args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-v".into(),
        "error".into(),
        "-i".into(),
        stage.to_string_lossy().into_owned(),
        "-vf".into(),
        format!("subtitles='{escaped}':force_style='{style}'"),
        "-c:a".into(),
        "copy".into(),
        "-c:v".into(),
        "libx264".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        burned.to_string_lossy().into_owned(),
    ];
    let burned_ok = run_encoder(ffmpeg, &args, None, 0, || {
        if cancel.load(Ordering::Acquire) {
            Err(cancelled())
        } else {
            Ok(())
        }
    }, &|_| {})
    .is_ok();
    let _ = fs::remove_file(&srt);
    if burned_ok && burned.is_file() {
        fs::rename(&burned, stage).map_err(|e| VediaError::io("替换烧录成片", e))?;
    } else {
        let _ = fs::remove_file(&burned);
    }
    Ok(())
}

pub(crate) fn run_encoder(
    ffmpeg: &Path,
    args: &[String],
    script: Option<&str>,
    duration: i64,
    check: impl FnMut() -> Result<(), VediaError>,
    progress: &(dyn Fn(u8) + Sync),
) -> Result<(), VediaError> {
    run_process(
        ffmpeg,
        args,
        script,
        duration,
        check,
        progress,
        FramePipe::None,
    )
}

// A batch writes its raw video straight into a duplicate of the continuous
// encoder's stdin. Rust owns the original descriptor until the last batch.
enum FramePipe<'a> {
    None,
    Produce(Stdio),
    Consume(&'a mut dyn FnMut(&ChildStdin) -> Result<(), VediaError>),
}

fn no_space() -> VediaError {
    VediaError::new(
        "no_space",
        "导出目录空间不足，原文件已保留。请释放空间或更换目录。",
    )
}

// Drain both pipes while checking cancellation, including during input
// probing and while a bounded producer is feeding a long-running encoder.
fn run_process(
    ffmpeg: &Path,
    args: &[String],
    script: Option<&str>,
    duration: i64,
    mut check: impl FnMut() -> Result<(), VediaError>,
    progress: &(dyn Fn(u8) + Sync),
    pipe: FramePipe,
) -> Result<(), VediaError> {
    check()?;
    let (stdout, feed) = match pipe {
        FramePipe::None => (Stdio::piped(), None),
        FramePipe::Produce(output) => (output, None),
        FramePipe::Consume(fill) => (Stdio::piped(), Some(fill)),
    };
    let mut child = Command::new(ffmpeg)
        .args(args)
        .stdin(if script.is_some() || feed.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(stdout)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| VediaError::io("启动媒体导出工具", e))?;
    let stdout = child.stdout.take();
    let mut stderr = child.stderr.take().unwrap();
    let mut errors = Vec::new();
    let input = child.stdin.take();
    let mut script_result = Ok(());
    let result = std::thread::scope(|scope| {
        if let Some(stdout) = stdout {
            scope.spawn(move || {
                let mut last = 0;
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if let Some(t) = line
                        .strip_prefix("out_time_us=")
                        .and_then(|s| s.parse::<i64>().ok())
                    {
                        let percent = (t.saturating_mul(100) / duration.max(1)).clamp(0, 99) as u8;
                        if percent > last {
                            progress(percent);
                            last = percent;
                        }
                    }
                }
            });
        }
        scope.spawn(|| {
            let _ = stderr.by_ref().take(16 * 1024).read_to_end(&mut errors);
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        });
        if let Some(mut input) = input {
            if let Some(feed) = feed {
                if let Err(error) = feed(&input) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(error);
                }
            } else if let Some(graph) = script {
                // Never block the cancellation loop while FFmpeg probes inputs.
                let result = &mut script_result;
                scope.spawn(move || *result = input.write_all(graph.as_bytes()));
            }
        }
        loop {
            if let Err(error) = check() {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status),
                Ok(None) => std::thread::sleep(Duration::from_millis(40)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(VediaError::io("完成媒体导出", e));
                }
            }
        }
    });
    let message = String::from_utf8_lossy(&errors);
    // In the two-process path a dead receiver can surface first as a
    // producer's broken pipe. Preserve cancellation and prefer the actual
    // disk or encoder diagnostic from the receiver when available.
    if result.as_ref().is_err_and(|e| e.code != "export_failed") {
        return result.map(|_| ());
    }
    if message.contains("No space left on device") || message.contains("Disk quota exceeded") {
        return Err(no_space());
    }
    if !result.as_ref().is_ok_and(|status| status.success()) {
        if encoder::encoder_error(&message) {
            return Err(encoder::unavailable());
        }
        result?;
        return Err(VediaError::new(
            "export_failed",
            "未能完成导出，原文件已保留。请检查选段内的画面、声音和磁盘可用空间。",
        ));
    }
    script_result.map_err(|e| VediaError::io("传递导出滤镜配置", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_platform_executable_beside_the_app_and_on_path() {
        let dir = std::env::temp_dir().join(new_id());
        fs::create_dir(&dir).unwrap();
        let packaged = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        fs::write(dir.join(packaged), b"tool").unwrap();
        assert_eq!(
            find_named(&dir, "ffmpeg").unwrap().file_name().unwrap(),
            packaged
        );

        let sidecar_dir = std::env::temp_dir().join(new_id());
        fs::create_dir(&sidecar_dir).unwrap();
        let sidecar = if cfg!(windows) {
            "ffmpeg-x86_64-pc-windows-msvc.exe"
        } else {
            "ffmpeg-aarch64-apple-darwin"
        };
        fs::write(sidecar_dir.join(sidecar), b"tool").unwrap();
        assert_eq!(
            find_in_dir(&sidecar_dir, "ffmpeg")
                .unwrap()
                .file_name()
                .unwrap(),
            sidecar
        );
        assert!(find_named(&sidecar_dir, "ffmpeg").is_none());
        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(sidecar_dir).unwrap();
    }
}
