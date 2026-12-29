use crate::error::VediaError;
use crate::model::{Asset, AssetKind, Project};
use crate::timeutil::{ffmpeg_rate, new_id, parse_fps, us_to_ffmpeg};
use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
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
    pub has_audio: bool,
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
            "stream=codec_type,codec_name,width,height,nb_frames",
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
        has_audio: audio.is_some(),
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
    let (encoder, hw) = ffmpeg
        .as_deref()
        .map(pick_best_h264_encoder)
        .unwrap_or_else(|| ("libx264".to_string(), false));
    ToolchainStatus {
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().into_owned()),
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().into_owned()),
        video_encoder: encoder,
        hardware_accelerated: hw,
    }
}

pub(crate) fn pick_best_h264_encoder(ffmpeg: &Path) -> (String, bool) {
    let out = Command::new(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .output();
    if let Ok(out) = out {
        let text = String::from_utf8_lossy(&out.stdout);
        #[cfg(target_os = "macos")]
        if text.contains("h264_videotoolbox") {
            return ("h264_videotoolbox".to_string(), true);
        }
        if text.contains("libx264") {
            return ("libx264".to_string(), false);
        }
    }
    ("libx264".to_string(), false)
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

fn require_audio(project: &Project, id: &str, label: &str) -> Result<(), VediaError> {
    if !project
        .asset(id)
        .is_some_and(|a| a.has_audio && Path::new(&a.source_path).is_file())
    {
        return Err(VediaError::new(
            "missing_audio",
            format!("「{label}」找不到音频，请重新指定素材。"),
        ));
    }
    Ok(())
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
    let assembled = project.assemble_active_episode();
    if assembled.is_empty() {
        return Err(VediaError::new(
            "empty_episode",
            "当前集没有任何镜头，无法导出。",
        ));
    }

    // Round absolute cut positions, never individual durations. Adjacent
    // clips share the same boundary even at fractional rates (e.g. 30000/1001).
    let (fps_num, fps_den) = parse_fps(&project.settings.fps);
    let frame_at = |us: i64| {
        let denominator = i128::from(fps_den) * 1_000_000;
        (i128::from(us) * i128::from(fps_num) + denominator / 2) / denominator
    };

    let episode_us: i64 = assembled.iter().map(|s| s.duration_us).sum();
    let RenderRange { start_us, end_us } = range.unwrap_or(RenderRange {
        start_us: 0,
        end_us: episode_us,
    });
    if start_us < 0
        || end_us > episode_us
        || start_us >= end_us
        || frame_at(end_us) <= frame_at(start_us)
    {
        return Err(VediaError::new(
            "bad_range",
            "导出范围无效，请在本集内至少选择一帧。",
        ));
    }
    let total_duration_us = end_us - start_us;
    let mut assembled: Vec<_> = assembled
        .into_iter()
        .filter(|s| s.timeline_start_us < end_us && s.timeline_start_us + s.duration_us > start_us)
        .collect();
    let music_in_range = |b: &crate::model::BgmClip| {
        !b.muted
            && b.volume > 0.0
            && b.timeline_start_us < end_us
            && b.duration_us(episode_us) > 0
            && b.timeline_start_us + b.duration_us(episode_us) > start_us
    };
    for shot in &assembled {
        if shot.picture_take.is_some() && shot.picture_asset.is_none() {
            return Err(VediaError::new(
                "missing_file",
                format!("「{}」画面引用无效", shot.title),
            ));
        }
        if let Some(take) = shot.voice_take.as_ref().filter(|t| {
            !t.muted
                && t.volume > 0.0
                && shot.timeline_start_us + (t.trim_out_us - t.trim_in_us) > start_us
        }) {
            require_audio(project, &take.asset_id, &shot.title)?;
        }
    }
    if let Some(ep) = project.active_episode() {
        for bgm in ep.bgm_clips.iter().filter(|b| music_in_range(b)) {
            require_audio(project, &bgm.asset_id, &bgm.label)?;
        }
    }

    let width = project.settings.width;
    let height = project.settings.height;
    let rate = ffmpeg_rate(&project.settings.fps);
    let sample_rate = project.settings.audio_sample_rate;
    let sample_at =
        |us: i64| (i128::from(us.max(0)) * i128::from(sample_rate) + 500_000) / 1_000_000;

    let mut inputs: Vec<Vec<String>> = Vec::new();
    let mut filter_parts: Vec<String> = Vec::new();
    let mut v_labels: Vec<String> = Vec::new();
    let mut a_labels: Vec<String> = Vec::new();

    let scale_chain = format!(
        "scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={rate},format=yuv420p"
    );

    for (idx, shot) in assembled.iter_mut().enumerate() {
        let source_start = shot.timeline_start_us;
        let source_end = source_start + shot.duration_us;
        let clip_start = source_start.max(start_us);
        let clip_end = source_end.min(end_us);
        let offset = clip_start - source_start;
        let skip = frame_at(clip_start) - frame_at(source_start);
        let frames = frame_at(clip_end) - frame_at(clip_start);
        shot.timeline_start_us = clip_start - start_us;
        shot.duration_us = clip_end - clip_start;
        if frames < 1 && source_start >= start_us && source_end <= end_us {
            return Err(VediaError::new(
                "short_shot",
                format!("「{}」在当前帧率下不足一帧。", shot.title),
            ));
        }
        let v_label = format!("v{idx}");
        if let (Some(take), Some(asset)) = (&shot.picture_take, &shot.picture_asset) {
            let src = Path::new(&asset.source_path);
            if !src.is_file() {
                return Err(VediaError::new(
                    "missing_file",
                    format!(
                        "镜头「{}」的素材文件不存在：{}",
                        shot.title, asset.source_path
                    ),
                ));
            }
            let input_idx = inputs.len();
            if asset.kind == AssetKind::Image && frames > 0 {
                inputs.push(vec![
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    rate.clone(),
                    "-i".into(),
                    asset.source_path.clone(),
                ]);
                filter_parts.push(format!(
                    "[{input_idx}:v:0]{scale_chain},trim=end_frame={frames},setpts=PTS-STARTPTS[{v_label}]"
                ));
            } else if asset.kind != AssetKind::Image {
                inputs.push(vec!["-i".into(), asset.source_path.clone()]);
                if frames > 0 {
                    filter_parts.push(format!(
                    "[{input_idx}:v:0]trim=start={}:end={},setpts=PTS-STARTPTS,{scale_chain},tpad=stop_mode=clone:stop=-1,trim=start_frame={skip}:end_frame={},setpts=PTS-STARTPTS[{v_label}]",
                    us_to_ffmpeg(take.trim_in_us),
                    us_to_ffmpeg(take.trim_out_us),skip+frames
                ));
                }
                // Include original audio from video if present and volume > 0
                if asset.has_audio && !take.muted && take.volume > 0.0 {
                    let a_label = format!("ao{idx}");
                    let delay = sample_at(shot.timeline_start_us);
                    filter_parts.push(format!(
                        "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.6},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,adelay={delay}S:all=1[{a_label}]",
                        us_to_ffmpeg(take.trim_in_us+offset),
                        us_to_ffmpeg(take.trim_out_us.min(take.trim_in_us+offset+shot.duration_us)),
                        take.volume
                    ));
                    a_labels.push(format!("[{a_label}]"));
                }
            }
        } else if frames > 0 {
            filter_parts.push(format!(
                "color=c=black:s={width}x{height}:r={rate},trim=end_frame={frames},setsar=1,format=yuv420p[{v_label}]"
            ));
        }
        if frames > 0 {
            v_labels.push(format!("[{v_label}]"));
        } else {
            shot.subtitle_enabled = false;
        }

        // Voice-over audio for this shot
        if let (Some(vtake), Some(vasset)) = (&shot.voice_take, &shot.voice_asset) {
            if vtake.trim_in_us + offset < vtake.trim_out_us
                && !vtake.muted
                && vtake.volume > 0.0
                && Path::new(&vasset.source_path).is_file()
            {
                let input_idx = inputs.len();
                inputs.push(vec!["-i".into(), vasset.source_path.clone()]);
                let a_label = format!("av{idx}");
                let delay = sample_at(shot.timeline_start_us);
                filter_parts.push(format!(
                    "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.6},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,adelay={delay}S:all=1[{a_label}]",
                    us_to_ffmpeg(vtake.trim_in_us+offset),
                    us_to_ffmpeg(vtake.trim_out_us.min(vtake.trim_in_us + offset + shot.duration_us)),
                    vtake.volume
                ));
                a_labels.push(format!("[{a_label}]"));
            }
        }
    }

    // Episode BGM clips
    if let Some(ep) = project.active_episode() {
        for (idx, bgm) in ep.bgm_clips.iter().enumerate() {
            let duration = bgm.duration_us(episode_us);
            if !music_in_range(bgm) {
                continue;
            }
            if let Some(asset) = project.asset(&bgm.asset_id) {
                if Path::new(&asset.source_path).is_file() {
                    let input_idx = inputs.len();
                    inputs.push(vec!["-i".into(), asset.source_path.clone()]);
                    let a_label = format!("ab{idx}");
                    let delay = sample_at(bgm.timeline_start_us - start_us);
                    let (head, tail) = bgm.fades(duration);
                    let mut ramps = String::new();
                    if head > 0 {
                        ramps.push_str(&format!(",afade=t=in:st=0:d={}", us_to_ffmpeg(head)));
                    }
                    if tail > 0 {
                        ramps.push_str(&format!(
                            ",afade=t=out:st={}:d={}",
                            us_to_ffmpeg(duration - tail),
                            us_to_ffmpeg(tail)
                        ));
                    }
                    // Apply the envelope on the full source clock before
                    // trimming the marked range, so fades never restart.
                    let from = sample_at(start_us - bgm.timeline_start_us);
                    let to = sample_at((end_us - bgm.timeline_start_us).min(duration));
                    if from > 0 || to < sample_at(duration) {
                        ramps.push_str(&format!(
                            ",atrim=start_sample={from}:end_sample={to},asetpts=PTS-STARTPTS"
                        ));
                    }
                    filter_parts.push(format!(
                        "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.6},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo{ramps},adelay={delay}S:all=1[{a_label}]",
                        us_to_ffmpeg(bgm.trim_in_us),
                        us_to_ffmpeg(bgm.trim_in_us + duration),
                        bgm.volume
                    ));
                    a_labels.push(format!("[{a_label}]"));
                }
            }
        }
    }

    // A one-frame concat input has no PTS interval. FFmpeg otherwise assigns
    // the next picture the same timestamp and the CFR muxer drops frames.
    // The absolute cut clock has already determined every shot's frame count.
    filter_parts.push(format!(
        "{}concat=n={}:v=1:a=0,settb=expr={fps_den}/{fps_num},setpts=N[vout]",
        v_labels.join(""),
        v_labels.len()
    ));

    filter_parts.push(format!(
        "anullsrc=channel_layout=stereo:sample_rate={sample_rate},atrim=duration={},asetpts=PTS-STARTPTS[abase]",
        us_to_ffmpeg(total_duration_us)
    ));
    if a_labels.is_empty() {
        filter_parts.push("[abase]anull[aout]".into());
    } else {
        let count = a_labels.len() + 1;
        filter_parts.push(format!(
            "[abase]{}amix=inputs={count}:duration=first:dropout_transition=0:normalize=0[aout]",
            a_labels.join("")
        ));
    }

    crate::documents::protect_sources(project, output_path)?;
    let stage = output_path.with_file_name(format!(".vedia-{}.mp4", new_id()));
    let (encoder, _) = pick_best_h264_encoder(&ffmpeg);
    let mut args = vec![
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];
    // Decoder pools multiply with each input, even for repeated files.
    let many_inputs = inputs.len() >= 12;
    if many_inputs {
        args.extend(["-filter_complex_threads".into(), "1".into()]);
    }
    for inp in inputs {
        if many_inputs {
            args.extend(["-threads".into(), "1".into()]);
        }
        args.extend(inp);
    }
    // Stay below the OS per-argument limit on long timelines.
    let graph = filter_parts.join(";");
    let script = if graph.len() >= 48 * 1024 {
        args.extend(["-filter_complex_script".into(), "pipe:0".into()]);
        Some(graph.as_str())
    } else {
        args.extend(["-filter_complex".into(), graph.clone()]);
        None
    };
    args.extend([
        "-map".into(),
        "[vout]".into(),
        "-map".into(),
        "[aout]".into(),
    ]);

    // Preserve the exact frame grid across concat and the MP4 muxer.
    args.extend(["-r:v".into(), rate, "-fps_mode:v".into(), "cfr".into()]);
    if encoder == "h264_videotoolbox" {
        // Avoid reordered timestamps clipping the final decoded frame on macOS.
        args.extend([
            "-bf:v".into(),
            "0".into(),
            "-c:v".into(),
            "h264_videotoolbox".into(),
            "-allow_sw".into(),
            "1".into(),
            "-b:v".into(),
            "8M".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ]);
    } else {
        args.extend([
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "veryfast".into(),
            "-crf".into(),
            "20".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ]);
    }

    args.extend([
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
        "-ar".into(),
        sample_rate.to_string(),
        "-ac".into(),
        "2".into(),
        "-movflags".into(),
        "+faststart".into(),
        stage.to_string_lossy().into_owned(),
    ]);

    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent).map_err(|e| VediaError::io("创建导出目录", e))?;
    }

    let check = || {
        if cancel.load(Ordering::Acquire) {
            Err(cancelled())
        } else {
            Ok(())
        }
    };
    let result =
        run_encoder(&ffmpeg, &args, script, total_duration_us, check, &progress).and_then(|()| {
            check()?;
            let encoded = inspect_mp4(&stage)?;
            if !encoded.has_audio
                || (encoded.width, encoded.height) != (width, height)
                || i128::from(encoded.frames) != frame_at(end_us) - frame_at(start_us)
            {
                return Err(incomplete_video());
            }
            check()
        });
    if let Err(error) = result {
        let _ = fs::remove_file(&stage);
        return Err(error);
    }
    if let Err(err) = fs::rename(&stage, output_path) {
        let _ = fs::remove_file(&stage);
        return Err(VediaError::io("保存导出视频", err));
    }

    let srt_path = crate::documents::sidecar(output_path, &assembled)?;
    progress(100);
    Ok(Mp4ExportResult {
        output_path: output_path.to_string_lossy().into_owned(),
        srt_path,
        encoder_used: encoder,
        duration_us: total_duration_us,
    })
}

fn cancelled() -> VediaError {
    VediaError::new("cancelled", "已取消导出，原文件未更改。")
}

// Read both pipes concurrently. Check cancellation and preview resource
// limits during slow input probing, before FFmpeg emits any progress.
pub(crate) fn run_encoder(
    ffmpeg: &Path,
    args: &[String],
    script: Option<&str>,
    duration: i64,
    mut check: impl FnMut() -> Result<(), VediaError>,
    progress: &(impl Fn(u8) + Sync),
) -> Result<(), VediaError> {
    check()?;
    let mut child = Command::new(ffmpeg)
        .args(args)
        .stdin(if script.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| VediaError::io("启动 FFmpeg 导出", e))?;
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let mut errors = Vec::new();
    let input = child.stdin.take();
    let mut script_result = Ok(());
    let result = std::thread::scope(|scope| {
        // Never block the cancellation loop while FFmpeg is probing inputs.
        if let (Some(mut pipe), Some(graph)) = (input, script) {
            let result = &mut script_result;
            scope.spawn(move || *result = pipe.write_all(graph.as_bytes()));
        }
        scope.spawn(|| {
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
        scope.spawn(|| {
            let _ = stderr.by_ref().take(16 * 1024).read_to_end(&mut errors);
            let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        });
        loop {
            if let Err(error) = check() {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            match child.try_wait() {
                Ok(Some(status)) => return Ok(status),
                Ok(None) => std::thread::sleep(Duration::from_millis(80)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(VediaError::io("等待 FFmpeg", e));
                }
            }
        }
    })?;
    if !result.success() {
        return Err(VediaError::new(
            "export_failed",
            format!(
                "FFmpeg 导出失败：{}",
                String::from_utf8_lossy(&errors).trim()
            ),
        ));
    }
    script_result.map_err(|e| VediaError::io("传递导出滤镜配置", e))
}
