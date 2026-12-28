use crate::audio_mix::{duck_volume_filter, voice_intervals, voice_processing_filters};
use crate::error::VediaError;
use crate::model::{Asset, AssetKind, Project};
use crate::timeutil::{ffmpeg_rate, new_id, parse_fps, us_to_ffmpeg, us_to_millis};
use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader, Read};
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

fn binary_file_names(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        if name.to_ascii_lowercase().ends_with(".exe") {
            vec![name.to_string()]
        } else {
            vec![name.to_string(), format!("{name}.exe")]
        }
    }
    #[cfg(not(windows))]
    {
        vec![name.to_string()]
    }
}

fn find_in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    for file_name in binary_file_names(name) {
        let direct = dir.join(&file_name);
        if direct.is_file() {
            return Some(direct);
        }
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

/// Locate bundled sidecar binary first (inside `.app/Contents/MacOS/` or next to the
/// Windows executable), then fall back to PATH.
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
            if let Some(found) = find_in_dir(&dir, name) {
                return Some(found);
            }
        }
    }
    for prefix in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
        if let Some(found) = find_in_dir(Path::new(prefix), name) {
            return Some(found);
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
        // Packaged Windows builds ship an LGPL FFmpeg without libx264.
        #[cfg(target_os = "windows")]
        if text.contains("h264_mf") {
            return ("h264_mf".to_string(), true);
        }
        if text.contains("libx264") {
            return ("libx264".to_string(), false);
        }
        #[cfg(not(target_os = "windows"))]
        if text.contains("h264_mf") {
            return ("h264_mf".to_string(), false);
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
    match fs::metadata(source_path) {
        Ok(meta) if meta.len() == 0 => {
            return Err(VediaError::new(
                "invalid_media",
                format!("{file_name} 是空文件，无法导入。"),
            ));
        }
        Ok(_) => {}
        Err(err) => return Err(VediaError::io("读取素材文件", err)),
    }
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
    let mut peaks_path: Option<String> = None;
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
        let status = Command::new(&ffmpeg)
            .args(["-nostdin", "-v", "error", "-i"]).arg(source_path)
            .args(["-filter_complex", "[0:a:0]aresample=8000,showwavespic=s=1600x64:colors=white:scale=sqrt:split_channels=0[wave]",
                "-map", "[wave]", "-frames:v", "1", "-update", "1"])
            .arg(&wave).status();
        if status.is_ok_and(|s| s.success()) && wave.is_file() {
            thumbnail_path = Some(wave.to_string_lossy().into_owned());
        }
        if let Some(path) = write_peak_envelope(
            &ffmpeg,
            source_path,
            &thumb_cache_dir,
            &asset_id,
            duration_us,
        ) {
            peaks_path = Some(path);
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
        peaks_path,
    })
}

fn discard_generated_thumbs(assets: &[Asset], thumb_cache_dir: &Path) {
    for asset in assets {
        if asset.kind == AssetKind::Image {
            continue;
        }
        if let Some(thumb) = &asset.thumbnail_path {
            let thumb_path = Path::new(thumb);
            if thumb_path.starts_with(thumb_cache_dir) {
                let _ = fs::remove_file(thumb_path);
            }
        }
    }
}

/// Probe a batch of local files. On the first failure, remove thumbnails created
/// for earlier files so a cancelled or rejected import does not leak cache.
pub fn probe_assets(paths: &[PathBuf], thumb_cache_dir: &Path) -> Result<Vec<Asset>, VediaError> {
    let mut assets = Vec::with_capacity(paths.len());
    for path in paths {
        match probe_asset(path, thumb_cache_dir) {
            Ok(asset) => assets.push(asset),
            Err(err) => {
                discard_generated_thumbs(&assets, thumb_cache_dir);
                return Err(err);
            }
        }
    }
    Ok(assets)
}

/// Bounded peak envelope: at most 2048 unsigned samples, streamed so long files stay light.
fn write_peak_envelope(
    ffmpeg: &Path,
    source_path: &Path,
    cache_dir: &Path,
    asset_id: &str,
    duration_us: i64,
) -> Option<String> {
    let mut child = Command::new(ffmpeg)
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(source_path)
        .args(["-ac", "1", "-ar", "8000", "-f", "f32le", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let expected = ((duration_us.max(1) as u128) * 8000 / 1_000_000).max(1) as usize;
    let buckets = expected.clamp(1, 2048);
    let mut peaks = vec![0.0f32; buckets];
    let mut buf = [0u8; 4096];
    let mut sample_index = 0usize;
    let mut leftover = Vec::new();
    loop {
        let n = stdout.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        leftover.extend_from_slice(&buf[..n]);
        let usable = leftover.len() / 4 * 4;
        for chunk in leftover[..usable].chunks_exact(4) {
            let sample = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]).abs();
            let bucket = (sample_index * buckets / expected.max(1)).min(buckets - 1);
            peaks[bucket] = peaks[bucket].max(sample);
            sample_index += 1;
        }
        leftover.drain(..usable);
    }
    let status = child.wait().ok()?;
    if !status.success() || sample_index == 0 {
        return None;
    }
    let packed: Vec<u8> = peaks
        .into_iter()
        .map(|peak| (peak.clamp(0.0, 1.0) * 255.0).round() as u8)
        .collect();
    let _ = fs::create_dir_all(cache_dir);
    let path = cache_dir.join(format!("{asset_id}.peaks.json"));
    let json = serde_json::json!({ "v": 1, "peaks": packed });
    fs::write(&path, serde_json::to_vec(&json).ok()?).ok()?;
    Some(path.to_string_lossy().into_owned())
}

/// Measure integrated loudness with EBU R128. Result is cached by the caller.
pub fn measure_integrated_lufs(source_path: &Path) -> Result<f32, VediaError> {
    let ffmpeg = resolve_binary("ffmpeg")
        .ok_or_else(|| VediaError::new("ffmpeg_missing", "找不到 FFmpeg，无法测量响度。"))?;
    let output = Command::new(ffmpeg)
        .args(["-nostdin", "-hide_banner", "-i"])
        .arg(source_path)
        .args(["-af", "ebur128=peak=true", "-f", "null", "-"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| VediaError::io("测量响度", e))?;
    let text = String::from_utf8_lossy(&output.stderr);
    parse_integrated_lufs(&text)
        .ok_or_else(|| VediaError::new("loudness_failed", "无法从素材中读出综合响度。"))
}

fn parse_integrated_lufs(text: &str) -> Option<f32> {
    let mut last = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("I:") {
            if let Some(value) = rest.split_whitespace().next() {
                if let Ok(parsed) = value.parse::<f32>() {
                    if parsed.is_finite() {
                        last = Some(parsed);
                    }
                }
            }
        }
    }
    last
}

pub fn cache_loudness(cache_dir: &Path, asset_id: &str, lufs: f32) -> Option<String> {
    let _ = fs::create_dir_all(cache_dir);
    let path = cache_dir.join(format!("{asset_id}.lufs.json"));
    let json = serde_json::json!({ "v": 1, "i_lufs": lufs });
    fs::write(&path, serde_json::to_vec(&json).ok()?).ok()?;
    Some(path.to_string_lossy().into_owned())
}

pub fn clear_media_cache(cache_dir: &Path) -> Result<u64, VediaError> {
    if !cache_dir.exists() {
        return Ok(0);
    }
    let mut removed = 0u64;
    for entry in fs::read_dir(cache_dir).map_err(|e| VediaError::io("读取缓存目录", e))? {
        let entry = entry.map_err(|e| VediaError::io("读取缓存目录", e))?;
        let path = entry.path();
        if path.is_file() {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&path).is_ok() {
                removed += size;
            }
        }
    }
    Ok(removed)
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

struct Mp4Graph {
    inputs: Vec<Vec<String>>,
    filter_parts: Vec<String>,
    temp_files: Vec<PathBuf>,
    total_duration_us: i64,
}

fn build_mp4_graph(
    project: &Project,
    output_path: &Path,
    ffmpeg: &Path,
) -> Result<Mp4Graph, VediaError> {
    let assembled = project.assemble_active_episode();
    if assembled.is_empty() {
        return Err(VediaError::new(
            "empty_episode",
            "当前集没有任何镜头，无法导出。",
        ));
    }

    for shot in &assembled {
        if shot.picture_take.is_some() && shot.picture_asset.is_none() {
            return Err(VediaError::new(
                "missing_file",
                format!("「{}」画面引用无效", shot.title),
            ));
        }
    }
    let mix = project
        .active_episode()
        .map(|ep| ep.audio_mix.clone())
        .unwrap_or_default();
    if let Some(ep) = project.active_episode() {
        if mix.track_audible(&mix.bgm) {
            for bgm in ep.bgm_clips.iter().filter(|b| !b.muted) {
                require_audio(project, &bgm.asset_id, &bgm.label)?;
            }
        }
    }
    if mix.track_audible(&mix.voice) {
        for shot in &assembled {
            if let Some(take) = &shot.voice_take {
                require_audio(project, &take.asset_id, &shot.title)?;
            }
        }
    }

    let width = project.settings.width;
    let height = project.settings.height;
    let rate = ffmpeg_rate(&project.settings.fps);
    let sample_rate = project.settings.audio_sample_rate;
    let total_duration_us = crate::transitions::timeline_duration(&assembled);

    let mut inputs: Vec<Vec<String>> = Vec::new();
    let mut filter_parts: Vec<String> = Vec::new();
    let mut shot_frames: Vec<i64> = Vec::new();

    let scale_chain = format!(
        "scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={rate},format=yuv420p"
    );

    // Round absolute cut positions, never individual durations. Adjacent
    // clips share the same boundary even at fractional rates (e.g. 30000/1001).
    let (fps_num, fps_den) = parse_fps(&project.settings.fps);
    let frame_at = |us: i64| {
        let denominator = i128::from(fps_den) * 1_000_000;
        (i128::from(us) * i128::from(fps_num) + denominator / 2) / denominator
    };
    for (idx, shot) in assembled.iter().enumerate() {
        let frames =
            frame_at(shot.timeline_start_us + shot.duration_us) - frame_at(shot.timeline_start_us);
        if frames < 1 {
            return Err(VediaError::new(
                "short_shot",
                format!("「{}」在当前帧率下不足一帧。", shot.title),
            ));
        }
        shot_frames.push(frames as i64);
        let v_label = format!("v{idx}");
        let mut picture_input: Option<usize> = None;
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
            picture_input = Some(input_idx);
            if asset.kind == AssetKind::Image {
                inputs.push(vec![
                    "-loop".into(),
                    "1".into(),
                    "-framerate".into(),
                    rate.clone(),
                    "-i".into(),
                    asset.source_path.clone(),
                ]);
                filter_parts.push(format!(
                    "[{input_idx}:v:0]{scale_chain},trim=end_frame={frames},setpts=PTS-STARTPTS,fps={rate}[{v_label}]"
                ));
            } else {
                inputs.push(vec!["-i".into(), asset.source_path.clone()]);
                filter_parts.push(format!(
                    "[{input_idx}:v:0]trim=start={}:end={},setpts=PTS-STARTPTS,{scale_chain},tpad=stop_mode=clone:stop=-1,trim=end_frame={frames},setpts=PTS-STARTPTS,fps={rate}[{v_label}]",
                    us_to_ffmpeg(take.trim_in_us),
                    us_to_ffmpeg(take.trim_out_us)
                ));
            }
        } else {
            filter_parts.push(format!(
                "color=c=black:s={width}x{height}:r={rate},trim=end_frame={frames},setpts=PTS-STARTPTS,fps={rate},setsar=1,format=yuv420p[{v_label}]"
            ));
        }
        let shot_dur = us_to_ffmpeg(shot.duration_us);
        let sil = format!("sil{idx}");
        filter_parts.push(format!(
            "anullsrc=channel_layout=stereo:sample_rate={sample_rate},atrim=duration={shot_dur},asetpts=PTS-STARTPTS[{sil}]"
        ));
        let mut bed_inputs = vec![format!("[{sil}]")];

        if let (Some(take), Some(asset), Some(input_idx)) =
            (&shot.picture_take, &shot.picture_asset, picture_input)
        {
            if mix.track_audible(&mix.picture)
                && asset.kind != AssetKind::Image
                && asset.has_audio
                && take.volume > 0.001
            {
                let a_label = format!("ao{idx}");
                let clip_us = (take.trim_out_us - take.trim_in_us).max(0);
                filter_parts.push(format!(
                    "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.3}{},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur={shot_dur},atrim=duration={shot_dur}[{a_label}]",
                    us_to_ffmpeg(take.trim_in_us),
                    us_to_ffmpeg(take.trim_out_us),
                    take.volume,
                    fade_filters(clip_us, project.settings.audio_fade_ms)
                ));
                bed_inputs.push(format!("[{a_label}]"));
            }
        }

        if mix.track_audible(&mix.voice) {
            if let (Some(vtake), Some(vasset)) = (&shot.voice_take, &shot.voice_asset) {
                if Path::new(&vasset.source_path).is_file() && vtake.volume > 0.001 {
                    let input_idx = inputs.len();
                    inputs.push(vec!["-i".into(), vasset.source_path.clone()]);
                    let a_label = format!("av{idx}");
                    let voice_end = vtake.trim_out_us.min(vtake.trim_in_us + shot.duration_us);
                    let clip_us = (voice_end - vtake.trim_in_us).max(0);
                    let voice_fx = voice_processing_filters(&mix, vtake.volume);
                    filter_parts.push(format!(
                        "[{input_idx}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,{voice_fx}{},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur={shot_dur},atrim=duration={shot_dur}[{a_label}]",
                        us_to_ffmpeg(vtake.trim_in_us),
                        us_to_ffmpeg(voice_end),
                        fade_filters(clip_us, project.settings.audio_fade_ms)
                    ));
                    bed_inputs.push(format!("[{a_label}]"));
                }
            }
        }

        let sa_label = format!("sa{idx}");
        if bed_inputs.len() == 1 {
            filter_parts.push(format!("[{sil}]anull[{sa_label}]"));
        } else {
            filter_parts.push(format!(
                "{}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[{sa_label}]",
                bed_inputs.join(""),
                bed_inputs.len()
            ));
        }
    }

    let (video_chain, audio_chain) =
        chain_shot_transitions(&assembled, &mut filter_parts, &shot_frames, fps_num, fps_den);

    let mut bgm_labels: Vec<String> = Vec::new();
    let duck_intervals = voice_intervals(project, &assembled);
    if mix.track_audible(&mix.bgm) {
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
                        if let Some(duck) = duck_volume_filter(&mix, &duck_intervals) {
                            let ducked = format!("abd{idx}");
                            filter_parts.push(format!("[{a_label}]{duck}[{ducked}]"));
                            bgm_labels.push(format!("[{ducked}]"));
                        } else {
                            bgm_labels.push(format!("[{a_label}]"));
                        }
                    }
                }
            }
        }
    }

    if bgm_labels.is_empty() {
        filter_parts.push(format!("[{audio_chain}]anull[aout]"));
    } else {
        filter_parts.push(format!(
            "anullsrc=channel_layout=stereo:sample_rate={sample_rate},atrim=duration={},asetpts=PTS-STARTPTS[abase]",
            us_to_ffmpeg(total_duration_us)
        ));
        let count = bgm_labels.len() + 2;
        filter_parts.push(format!(
            "[abase][{audio_chain}]{}amix=inputs={count}:duration=first:dropout_transition=0:normalize=0[aout]",
            bgm_labels.join("")
        ));
    }

    let mut temp_files: Vec<PathBuf> = Vec::new();
    if project.settings.burn_subtitles {
        if ffmpeg_has_filter(&ffmpeg, "subtitles") {
            let candidate = output_path.with_file_name(format!(".vedia-{}.ass", new_id()));
            if crate::subtitles::write_ass(
                &candidate,
                &assembled,
                &project.settings.subtitle_style,
                width,
                height,
            )? {
                let filter = crate::subtitles::subtitles_filter(&candidate);
                filter_parts.push(format!("[{video_chain}]{filter}[vout]"));
                temp_files.push(candidate);
            } else {
                filter_parts.push(format!("[{video_chain}]null[vout]"));
            }
        } else {
            let parent = output_path.parent().unwrap_or_else(|| Path::new("."));
            let overlays = crate::subtitles::write_subtitle_overlays(
                parent,
                &assembled,
                &project.settings.subtitle_style,
                width,
                height,
            )?;
            if overlays.is_empty() {
                filter_parts.push(format!("[{video_chain}]null[vout]"));
            } else {
                let mut current = video_chain.clone();
                for (idx, overlay) in overlays.iter().enumerate() {
                    inputs.push(vec!["-i".into(), overlay.path.to_string_lossy().into_owned()]);
                    let input_idx = inputs.len() - 1;
                    let next = if idx + 1 == overlays.len() {
                        "vout".to_string()
                    } else {
                        format!("vo{idx}")
                    };
                    let start = us_to_ffmpeg(overlay.start_us);
                    let end = us_to_ffmpeg(overlay.end_us);
                    filter_parts.push(format!(
                        "[{current}][{input_idx}:v:0]overlay=0:0:enable='gte(t,{start})*lt(t,{end})'[{next}]"
                    ));
                    current = next;
                    temp_files.push(overlay.path.clone());
                }
            }
        }
    } else {
        filter_parts.push(format!("[{video_chain}]null[vout]"));
    }

    if let Err(error) = crate::documents::protect_sources(project, output_path) {
        for path in &temp_files {
            let _ = fs::remove_file(path);
        }
        return Err(error);
    }
    Ok(Mp4Graph {
        inputs,
        filter_parts,
        temp_files,
        total_duration_us,
    })
}

pub fn render_mp4(
    project: &Project,
    output_path: &Path,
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
    let graph = build_mp4_graph(project, output_path, &ffmpeg)?;
    let inputs = graph.inputs;
    let filter_parts = graph.filter_parts;
    let temp_files = graph.temp_files;
    let total_duration_us = graph.total_duration_us;
    let assembled = project.assemble_active_episode();
    let rate = ffmpeg_rate(&project.settings.fps);
    let sample_rate = project.settings.audio_sample_rate;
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
    for inp in inputs {
        args.extend(inp);
    }
    let filter_complex = filter_parts.join(";");
    args.extend([
        "-filter_complex".into(),
        filter_complex,
        "-map".into(),
        "[vout]".into(),
        "-map".into(),
        "[aout]".into(),
    ]);

    if encoder == "h264_videotoolbox" {
        // Preserve the exact frame grid across concat and the MP4 muxer.
        // Avoid reordered timestamps clipping the final decoded frame on macOS.
        args.extend([
            "-r:v".into(),
            rate.clone(),
            "-fps_mode:v".into(),
            "cfr".into(),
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
    } else if encoder == "h264_mf" {
        args.extend([
            "-r:v".into(),
            rate.clone(),
            "-fps_mode:v".into(),
            "cfr".into(),
            "-c:v".into(),
            "h264_mf".into(),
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

    let result = run_encoder(&ffmpeg, &args, total_duration_us, cancel, &progress);
    for path in &temp_files {
        let _ = fs::remove_file(path);
    }
    if let Err(error) = result {
        let _ = fs::remove_file(&stage);
        return Err(error);
    }
    if cancel.load(Ordering::Acquire) {
        let _ = fs::remove_file(&stage);
        return Err(cancelled());
    }

    if let Err(err) = crate::documents::replace_destination(&stage, output_path) {
        let _ = fs::remove_file(&stage);
        return Err(err);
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

fn fade_filters(duration_us: i64, fade_ms: u32) -> String {
    let fade_ms = fade_ms.min(80);
    if fade_ms == 0 || duration_us <= i64::from(fade_ms) * 2_000 {
        return String::new();
    }
    let fade = f64::from(fade_ms) / 1000.0;
    let start_out = (duration_us as f64 / 1_000_000.0) - fade;
    format!(",afade=t=in:st=0:d={fade:.3},afade=t=out:st={start_out:.3}:d={fade:.3}")
}

fn cancelled() -> VediaError {
    VediaError::new("cancelled", "已取消导出，原文件未更改。")
}

fn ffmpeg_has_filter(ffmpeg: &Path, name: &str) -> bool {
    Command::new(ffmpeg)
        .args(["-hide_banner", "-filters"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .is_some_and(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .any(|line| line.split_whitespace().nth(1) == Some(name))
        })
}

/// Join per-shot picture and audio beds. Crossfades overlap both streams by the
/// same duration so the mixed soundtrack stays locked to picture.
fn chain_shot_transitions(
    assembled: &[crate::model::AssembledShot],
    filter_parts: &mut Vec<String>,
    shot_frames: &[i64],
    fps_num: i64,
    fps_den: i64,
) -> (String, String) {
    if assembled.len() == 1 {
        return ("v0".into(), "sa0".into());
    }
    let mut vcur = "v0".to_string();
    let mut acur = "sa0".to_string();
    let mut timeline_us = assembled[0].duration_us;
    let mut timeline_frames = shot_frames[0];
    for i in 1..assembled.len() {
        let transition = crate::transitions::clamp_pair(
            &assembled[i - 1].transition_out,
            assembled[i - 1].duration_us,
            assembled[i].duration_us,
        );
        let vnext = format!("vx{i}");
        let anext = format!("ax{i}");
        match transition.kind {
            crate::model::TransitionKind::Crossfade => {
                let fade_frames = ((i128::from(transition.duration_us) * i128::from(fps_num)
                    + (i128::from(fps_den) * 1_000_000) / 2)
                    / (i128::from(fps_den) * 1_000_000))
                    .max(1) as i64;
                let offset_frames = (timeline_frames - fade_frames).max(0);
                let offset_us = (offset_frames * fps_den * 1_000_000) / fps_num;
                let fade_us = (fade_frames * fps_den * 1_000_000) / fps_num;
                filter_parts.push(format!(
                    "[{vcur}][v{i}]xfade=transition=fade:duration={}:offset={}[{vnext}]",
                    us_to_ffmpeg(fade_us),
                    us_to_ffmpeg(offset_us)
                ));
                filter_parts.push(format!(
                    "[{acur}][sa{i}]acrossfade=d={}:c1=tri:c2=tri[{anext}]",
                    us_to_ffmpeg(fade_us)
                ));
                timeline_us = timeline_us + assembled[i].duration_us - fade_us;
                timeline_frames = timeline_frames + shot_frames[i] - fade_frames;
            }
            crate::model::TransitionKind::FadeBlack => {
                let fade = us_to_ffmpeg(transition.duration_us);
                let start = us_to_ffmpeg((timeline_us - transition.duration_us).max(0));
                let vfade = format!("vf{i}");
                let vin = format!("vi{i}");
                let afade = format!("af{i}");
                let ain = format!("ai{i}");
                filter_parts.push(format!(
                    "[{vcur}]fade=t=out:st={start}:d={fade}:color=black[{vfade}]"
                ));
                filter_parts.push(format!("[v{i}]fade=t=in:st=0:d={fade}:color=black[{vin}]"));
                filter_parts.push(format!("[{vfade}][{vin}]concat=n=2:v=1:a=0[{vnext}]"));
                filter_parts.push(format!(
                    "[{acur}]afade=t=out:st={start}:d={fade}[{afade}]"
                ));
                filter_parts.push(format!("[sa{i}]afade=t=in:st=0:d={fade}[{ain}]"));
                filter_parts.push(format!("[{afade}][{ain}]concat=n=2:v=0:a=1[{anext}]"));
                timeline_us += assembled[i].duration_us;
                timeline_frames += shot_frames[i];
            }
            crate::model::TransitionKind::None => {
                filter_parts.push(format!("[{vcur}][v{i}]concat=n=2:v=1:a=0[{vnext}]"));
                filter_parts.push(format!("[{acur}][sa{i}]concat=n=2:v=0:a=1[{anext}]"));
                timeline_us += assembled[i].duration_us;
                timeline_frames += shot_frames[i];
            }
        }
        vcur = vnext;
        acur = anext;
    }
    (vcur, acur)
}

/// Exposed for tests that inspect the export graph without muxing a file.
pub fn mp4_filter_complex(project: &Project) -> Result<String, VediaError> {
    let ffmpeg = resolve_binary("ffmpeg").unwrap_or_else(|| PathBuf::from("ffmpeg"));
    let graph = build_mp4_graph(project, Path::new("vedia-filter-preview.mp4"), &ffmpeg)?;
    for path in &graph.temp_files {
        let _ = fs::remove_file(path);
    }
    Ok(graph.filter_parts.join(";"))
}

// Read both pipes concurrently. Checking the flag on a timer also supports
// cancellation during slow input probing, before FFmpeg emits any progress.
fn run_encoder(
    ffmpeg: &Path,
    args: &[String],
    duration: i64,
    cancel: &AtomicBool,
    progress: &(impl Fn(u8) + Sync),
) -> Result<(), VediaError> {
    if cancel.load(Ordering::Acquire) {
        return Err(cancelled());
    }
    let mut child = Command::new(ffmpeg)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| VediaError::io("启动 FFmpeg 导出", e))?;
    let stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let mut errors = Vec::new();
    let result = std::thread::scope(|scope| {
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
            let _ = stderr.read_to_end(&mut errors);
        });
        loop {
            if cancel.load(Ordering::Acquire) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(cancelled());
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
    Ok(())
}
