mod batches;
mod encoder;
mod graph;

pub(crate) use encoder::{with_encoder, H264Encoder};

use crate::error::VediaError;
use crate::model::{Asset, AssetKind, Project};
use crate::timeutil::{new_id, us_to_ffmpeg};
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

/// Locate bundled sidecar binary first (inside `.app/Contents/MacOS/`), then fall back to PATH.
pub fn resolve_binary(name: &str) -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let direct = dir.join(name);
            if direct.is_file() {
                return Some(direct);
            }
            // Dev mode sidecar with target triple
            if let Ok(entries) = fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let fname = entry.file_name();
                    let s = fname.to_string_lossy();
                    if s.starts_with(&format!("{name}-")) && entry.path().is_file() {
                        return Some(entry.path());
                    }
                }
            }
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for prefix in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let p = PathBuf::from(prefix).join(name);
        if p.is_file() {
            return Some(p);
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
        hardware_accelerated: encoder == Some(H264Encoder::VideoToolbox),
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
/// Optionally extracts a small JPEG thumbnail into `thumb_cache_dir`.
pub fn probe_asset(source_path: &Path, thumb_cache_dir: &Path) -> Result<Asset, VediaError> {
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

    if let Some(ffprobe) = resolve_binary("ffprobe") {
        let output = Command::new(&ffprobe)
            .args([
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
            ])
            .arg(source_path)
            .stdin(Stdio::null())
            .output();
        if let Ok(out) = output {
            if out.status.success() {
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(dur_str) = json
                        .get("format")
                        .and_then(|f| f.get("duration"))
                        .and_then(|d| d.as_str())
                    {
                        if let Ok(secs) = dur_str.parse::<f64>() {
                            if secs.is_finite() && secs > 0.05 {
                                duration_us = (secs * 1_000_000.0).round() as i64;
                            }
                        }
                    }
                    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
                        has_audio = false;
                        for stream in streams {
                            match stream.get("codec_type").and_then(|c| c.as_str()) {
                                Some("video") => {
                                    width = stream
                                        .get("width")
                                        .and_then(|v| v.as_u64())
                                        .map(|v| v as u32);
                                    height = stream
                                        .get("height")
                                        .and_then(|v| v.as_u64())
                                        .map(|v| v as u32);
                                }
                                Some("audio") => {
                                    has_audio = true;
                                }
                                _ => {}
                            }
                        }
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

    // Generate lightweight thumbnail for videos & images
    let mut thumbnail_path: Option<String> = None;
    if kind == AssetKind::Image {
        thumbnail_path = Some(source_path.to_string_lossy().into_owned());
    } else if kind == AssetKind::Video {
        if let Some(ffmpeg) = resolve_binary("ffmpeg") {
            let _ = fs::create_dir_all(thumb_cache_dir);
            let thumb_file = thumb_cache_dir.join(format!("{asset_id}.jpg"));
            let seek_us = (duration_us / 5).min(1_000_000);
            let status = Command::new(&ffmpeg)
                .args([
                    "-nostdin",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-ss",
                    &us_to_ffmpeg(seek_us),
                    "-i",
                ])
                .arg(source_path)
                .args([
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=360:-2",
                    "-q:v",
                    "5",
                    "-update",
                    "1",
                ])
                .arg(&thumb_file)
                .stdin(Stdio::null())
                .status();
            if status.is_ok_and(|s| s.success()) && thumb_file.is_file() {
                thumbnail_path = Some(thumb_file.to_string_lossy().into_owned());
            }
        }
    } else if let Some(ffmpeg) = resolve_binary("ffmpeg") {
        // Store a bounded waveform thumbnail, never decode whole tracks in the webview.
        let _ = fs::create_dir_all(thumb_cache_dir);
        let wave = thumb_cache_dir.join(format!("{asset_id}.png"));
        let status = Command::new(ffmpeg)
            .args(["-nostdin", "-v", "error", "-i"]).arg(source_path)
            .args(["-filter_complex", "[0:a:0]aresample=8000,showwavespic=s=1600x64:colors=white:scale=sqrt:split_channels=0[wave]",
                "-map", "[wave]", "-frames:v", "1", "-update", "1"])
            .arg(&wave).status();
        if status.is_ok_and(|s| s.success()) && wave.is_file() {
            thumbnail_path = Some(wave.to_string_lossy().into_owned());
        }
    }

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

fn require_audio<'a>(project: &'a Project, id: &str, label: &str) -> Result<&'a Asset, VediaError> {
    project
        .asset(id)
        .filter(|a| a.has_audio && Path::new(&a.source_path).is_file())
        .ok_or_else(|| {
            VediaError::new(
                "missing_audio",
                format!("「{label}」找不到音频，请重新指定素材。"),
            )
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
    let plan = graph::Plan::new(project, range)?;
    crate::documents::protect_sources(project, output_path)?;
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
    let encoder = with_encoder(&ffmpeg, &stage, |encoder| {
        let render = batches::Renderer {
            plan: &plan,
            ffmpeg: &ffmpeg,
            stage: &stage,
            encoder,
            cancel,
            progress: &report,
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
        render.check()
    })?;
    if let Err(err) = fs::rename(&stage, output_path) {
        let _ = fs::remove_file(&stage);
        return Err(VediaError::io("保存导出视频", err));
    }

    let srt_path = crate::documents::sidecar(output_path, &plan.shots)?;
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
        .map_err(|e| VediaError::io("启动 FFmpeg 导出", e))?;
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
                    return Err(VediaError::io("等待 FFmpeg", e));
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
        if let Err(error) = result {
            if !error.message.contains("Broken pipe") || message.trim().is_empty() {
                return Err(error);
            }
        }
        return Err(VediaError::new(
            "export_failed",
            format!("FFmpeg 导出失败：{}", message.trim()),
        ));
    }
    script_result.map_err(|e| VediaError::io("传递导出滤镜配置", e))
}
