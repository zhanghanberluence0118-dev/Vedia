use crate::error::VediaError;
use crate::model::{Asset, AssetKind, Project};
use crate::timeutil::{ffmpeg_rate, new_id, srt_timestamp, us_to_ffmpeg, us_to_millis};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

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
    for prefix in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        let p = PathBuf::from(prefix).join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    // Check via PATH
    if Command::new(name)
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok()
    {
        return Some(PathBuf::from(name));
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

fn pick_best_h264_encoder(ffmpeg: &Path) -> (String, bool) {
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
        4_000_000
    };
    let mut width: Option<u32> = None;
    let mut height: Option<u32> = None;
    let mut has_audio = kind == AssetKind::Audio;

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
                ])
                .arg(&thumb_file)
                .stdin(Stdio::null())
                .status();
            if status.is_ok_and(|s| s.success()) && thumb_file.is_file() {
                thumbnail_path = Some(thumb_file.to_string_lossy().into_owned());
            }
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

/// Export active episode directly to H.264 MP4 (+ sidecar SRT subtitles).
/// Uses Apple VideoToolbox hardware acceleration on macOS when available.
pub fn export_mp4(project: &Project, output_path: &Path) -> Result<Mp4ExportResult, VediaError> {
    let ffmpeg = resolve_binary("ffmpeg").ok_or_else(|| {
        VediaError::new(
            "ffmpeg_missing",
            "找不到内置或系统 FFmpeg，无法导出 MP4。",
        )
    })?;
    let assembled = project.assemble_active_episode();
    if assembled.is_empty() {
        return Err(VediaError::new("empty_episode", "当前集没有任何镜头，无法导出。"));
    }

    let width = project.settings.width;
    let height = project.settings.height;
    let rate = ffmpeg_rate(&project.settings.fps);
    let sample_rate = project.settings.audio_sample_rate;
    let total_duration_us: i64 = assembled.iter().map(|s| s.duration_us).sum();

    let mut inputs: Vec<Vec<String>> = Vec::new();
    let mut filter_parts: Vec<String> = Vec::new();
    let mut v_labels: Vec<String> = Vec::new();
    let mut a_labels: Vec<String> = Vec::new();

    let scale_chain = format!(
        "scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={rate},format=yuv420p"
    );

    for (idx, shot) in assembled.iter().enumerate() {
        let v_label = format!("v{idx}");
        if let (Some(take), Some(asset)) = (&shot.picture_take, &shot.picture_asset) {
            let src = Path::new(&asset.source_path);
            if !src.is_file() {
                return Err(VediaError::new(
                    "missing_file",
                    format!("镜头「{}」的素材文件不存在：{}", shot.title, asset.source_path),
                ));
            }
            let input_idx = inputs.len();
            if asset.kind == AssetKind::Image {
                inputs.push(vec![
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    rate.clone(),
                    "-t".into(),
                    us_to_ffmpeg(shot.duration_us),
                    "-i".into(),
                    asset.source_path.clone(),
                ]);
                filter_parts.push(format!(
                    "[{input_idx}:v:0]{scale_chain},trim=duration={},setpts=PTS-STARTPTS[{v_label}]",
                    us_to_ffmpeg(shot.duration_us)
                ));
            } else {
                inputs.push(vec!["-i".into(), asset.source_path.clone()]);
                filter_parts.push(format!(
                    "[{input_idx}:v:0]trim=start={}:end={},setpts=PTS-STARTPTS,{scale_chain}[{v_label}]",
                    us_to_ffmpeg(take.trim_in_us),
                    us_to_ffmpeg(take.trim_out_us)
                ));
                // Include original audio from video if present and volume > 0
                if asset.has_audio && take.volume > 0.001 {
                    let a_label = format!("ao{idx}");
                    let delay = us_to_millis(shot.timeline_start_us);
                    filter_parts.push(format!(
                        "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.3},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,adelay={delay}|{delay}[{a_label}]",
                        us_to_ffmpeg(take.trim_in_us),
                        us_to_ffmpeg(take.trim_out_us),
                        take.volume
                    ));
                    a_labels.push(format!("[{a_label}]"));
                }
            }
        } else {
            let input_idx = inputs.len();
            inputs.push(vec![
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                format!(
                    "color=c=black:s={width}x{height}:r={rate}:d={}",
                    us_to_ffmpeg(shot.duration_us)
                ),
            ]);
            filter_parts.push(format!(
                "[{input_idx}:v:0]setsar=1,fps={rate},format=yuv420p,setpts=PTS-STARTPTS[{v_label}]"
            ));
        }
        v_labels.push(format!("[{v_label}]"));

        // Voice-over audio for this shot
        if let (Some(vtake), Some(vasset)) = (&shot.voice_take, &shot.voice_asset) {
            if Path::new(&vasset.source_path).is_file() && vtake.volume > 0.001 {
                let input_idx = inputs.len();
                inputs.push(vec!["-i".into(), vasset.source_path.clone()]);
                let a_label = format!("av{idx}");
                let delay = us_to_millis(shot.timeline_start_us);
                filter_parts.push(format!(
                    "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.3},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,adelay={delay}|{delay}[{a_label}]",
                    us_to_ffmpeg(vtake.trim_in_us),
                    us_to_ffmpeg(vtake.trim_out_us),
                    vtake.volume
                ));
                a_labels.push(format!("[{a_label}]"));
            }
        }
    }

    // Episode BGM clips
    if let Some(ep) = project.active_episode() {
        for (idx, bgm) in ep.bgm_clips.iter().enumerate() {
            if bgm.muted || bgm.volume <= 0.001 {
                continue;
            }
            if let Some(asset) = project.asset(&bgm.asset_id) {
                if Path::new(&asset.source_path).is_file() {
                    let input_idx = inputs.len();
                    inputs.push(vec!["-i".into(), asset.source_path.clone()]);
                    let a_label = format!("ab{idx}");
                    let delay = us_to_millis(bgm.timeline_start_us);
                    filter_parts.push(format!(
                        "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.3},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,adelay={delay}|{delay}[{a_label}]",
                        us_to_ffmpeg(bgm.trim_in_us),
                        us_to_ffmpeg(bgm.trim_out_us),
                        bgm.volume
                    ));
                    a_labels.push(format!("[{a_label}]"));
                }
            }
        }
    }

    filter_parts.push(format!(
        "{}concat=n={}:v=1:a=0[vout]",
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
            "{}[abase]amix=inputs={count}:duration=first:dropout_transition=0:normalize=0[aout]",
            a_labels.join("")
        ));
    }

    let (encoder, _) = pick_best_h264_encoder(&ffmpeg);
    let mut args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];
    for inp in inputs {
        args.extend(inp);
    }
    args.extend([
        "-filter_complex".into(),
        filter_parts.join(";"),
        "-map".into(),
        "[vout]".into(),
        "-map".into(),
        "[aout]".into(),
    ]);

    if encoder == "h264_videotoolbox" {
        args.extend([
            "-c:v".into(),
            "h264_videotoolbox".into(),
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
        output_path.to_string_lossy().into_owned(),
    ]);

    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent).map_err(|e| VediaError::io("创建导出目录", e))?;
    }

    let out = Command::new(&ffmpeg)
        .args(&args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| VediaError::io("启动 FFmpeg 导出", e))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(VediaError::new(
            "export_failed",
            format!("FFmpeg 导出失败：{}", stderr.trim()),
        ));
    }

    // Also emit sidecar .srt subtitle file if any shot has dialogue
    let mut srt_content = String::new();
    let mut cue_idx = 1usize;
    for shot in &assembled {
        if shot.subtitle_enabled && !shot.dialogue_text.trim().is_empty() {
            if cue_idx > 1 {
                srt_content.push('\n');
            }
            srt_content.push_str(&format!(
                "{cue_idx}\n{} --> {}\n{}\n",
                srt_timestamp(shot.timeline_start_us),
                srt_timestamp(shot.timeline_start_us + shot.duration_us),
                shot.dialogue_text.trim()
            ));
            cue_idx += 1;
        }
    }
    let srt_path = if !srt_content.is_empty() {
        let p = output_path.with_extension("srt");
        let _ = fs::write(&p, srt_content);
        Some(p.to_string_lossy().into_owned())
    } else {
        None
    };

    Ok(Mp4ExportResult {
        output_path: output_path.to_string_lossy().into_owned(),
        srt_path,
        encoder_used: encoder,
        duration_us: total_duration_us,
    })
}
