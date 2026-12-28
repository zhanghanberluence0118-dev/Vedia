//! Lightweight, bounded preview proxies for clips the desktop WebView cannot decode.
use crate::error::VediaError;
use crate::media::{infer_kind, pick_best_h264_encoder, resolve_binary};
use crate::model::AssetKind;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::SystemTime;

const DEFAULT_CACHE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_CACHE_FILES: usize = 32;
const PREVIEW_MAX_WIDTH: u32 = 960;

#[derive(Debug, Clone, Serialize)]
pub struct PreviewInspect {
    pub source_path: String,
    pub kind: String,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub pix_fmt: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub likely_webview_playable: bool,
    pub diagnostic: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PreviewProxyResult {
    pub source_path: String,
    pub preview_path: String,
    pub reused: bool,
    pub encoder_used: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct PreviewCacheStatus {
    pub directory: String,
    pub files: usize,
    pub bytes: u64,
    pub limit_bytes: u64,
}

pub fn cache_limit_bytes() -> u64 {
    std::env::var("VEDIA_PREVIEW_CACHE_BYTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|v| *v >= 8 * 1024 * 1024)
        .unwrap_or(DEFAULT_CACHE_BYTES)
}

pub fn inspect_preview(source_path: &Path) -> Result<PreviewInspect, VediaError> {
    if !source_path.is_file() {
        return Err(VediaError::new(
            "file_not_found",
            format!("找不到本地文件：{}", source_path.display()),
        ));
    }
    let kind = infer_kind(source_path);
    if kind == AssetKind::Image {
        return Ok(PreviewInspect {
            source_path: source_path.to_string_lossy().into_owned(),
            kind: "image".into(),
            video_codec: None,
            audio_codec: None,
            pix_fmt: None,
            width: None,
            height: None,
            likely_webview_playable: true,
            diagnostic: "图片可直接预览。".into(),
        });
    }
    let probe = probe_streams(source_path)?;
    let playable = likely_playable(source_path, &probe);
    let diagnostic = if playable {
        format!(
            "素材编码 {} / {}，可先尝试系统预览。",
            probe.video_codec.as_deref().unwrap_or("未知画面"),
            probe.audio_codec.as_deref().unwrap_or("无音轨")
        )
    } else {
        format!(
            "系统预览可能无法解码 {}（{}，{}）。可生成最长边 {} 的轻量 H.264 预览，缓存可随时清理。",
            probe.video_codec.as_deref().unwrap_or("未知编码"),
            probe.pix_fmt.as_deref().unwrap_or("未知像素格式"),
            source_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("未知容器"),
            PREVIEW_MAX_WIDTH
        )
    };
    Ok(PreviewInspect {
        source_path: source_path.to_string_lossy().into_owned(),
        kind: if kind == AssetKind::Audio {
            "audio".into()
        } else {
            "video".into()
        },
        video_codec: probe.video_codec,
        audio_codec: probe.audio_codec,
        pix_fmt: probe.pix_fmt,
        width: probe.width,
        height: probe.height,
        likely_webview_playable: playable,
        diagnostic,
    })
}

pub fn prepare_preview_proxy(
    source_path: &Path,
    cache_dir: &Path,
) -> Result<PreviewProxyResult, VediaError> {
    if !source_path.is_file() {
        return Err(VediaError::new(
            "file_not_found",
            format!("找不到本地文件：{}", source_path.display()),
        ));
    }
    if infer_kind(source_path) != AssetKind::Video {
        return Err(VediaError::new(
            "preview_unsupported",
            "只有视频素材需要生成预览代理。",
        ));
    }
    fs::create_dir_all(cache_dir).map_err(|e| VediaError::io("创建预览缓存目录", e))?;
    let dest = cache_dir.join(format!("{}.mp4", cache_key(source_path)?));
    if dest.is_file() && dest.metadata().map(|m| m.len() > 1024).unwrap_or(false) {
        touch(&dest);
        return Ok(PreviewProxyResult {
            source_path: source_path.to_string_lossy().into_owned(),
            preview_path: dest.to_string_lossy().into_owned(),
            reused: true,
            encoder_used: "cache".into(),
            bytes: dest.metadata().map(|m| m.len()).unwrap_or(0),
        });
    }

    let ffmpeg = resolve_binary("ffmpeg").ok_or_else(|| {
        VediaError::new("ffmpeg_missing", "找不到 FFmpeg，无法生成预览代理。")
    })?;
    let (encoder, _) = pick_best_h264_encoder(&ffmpeg);
    let tmp = dest.with_extension("tmp.mp4");
    let _ = fs::remove_file(&tmp);
    let scale = format!(
        "scale='min({PREVIEW_MAX_WIDTH},iw)':-2:force_divisible_by=2,format=yuv420p"
    );
    let mut args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        source_path.to_string_lossy().into_owned(),
        "-map".into(),
        "0:v:0".into(),
        "-map".into(),
        "0:a:0?".into(),
        "-vf".into(),
        scale,
        "-c:v".into(),
        encoder.clone(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-c:a".into(),
        "aac".into(),
        "-ac".into(),
        "2".into(),
        "-b:a".into(),
        "96k".into(),
        "-movflags".into(),
        "+faststart".into(),
    ];
    if encoder == "h264_videotoolbox" {
        args.extend([
            "-allow_sw".into(),
            "1".into(),
            "-b:v".into(),
            "1200k".into(),
            "-bf".into(),
            "0".into(),
        ]);
    } else if encoder == "h264_mf" {
        args.extend(["-b:v".into(), "1200k".into()]);
    } else if encoder == "libx264" {
        args.extend([
            "-preset".into(),
            "veryfast".into(),
            "-crf".into(),
            "28".into(),
        ]);
    } else {
        return Err(VediaError::new(
            "encoder_missing",
            "当前 FFmpeg 没有可用的 H.264 编码器，无法生成预览。",
        ));
    }
    args.push(tmp.to_string_lossy().into_owned());

    let output = Command::new(&ffmpeg)
        .args(&args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| VediaError::io("启动预览转码", e))?;
    if !output.status.success() || !tmp.is_file() {
        let _ = fs::remove_file(&tmp);
        return Err(VediaError::new(
            "preview_failed",
            format!(
                "预览转码失败：{}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
        ));
    }
    fs::rename(&tmp, &dest).map_err(|e| VediaError::io("保存预览代理", e))?;
    enforce_cache_limits(cache_dir)?;
    Ok(PreviewProxyResult {
        source_path: source_path.to_string_lossy().into_owned(),
        preview_path: dest.to_string_lossy().into_owned(),
        reused: false,
        encoder_used: encoder,
        bytes: dest.metadata().map(|m| m.len()).unwrap_or(0),
    })
}

pub fn preview_cache_status(cache_dir: &Path) -> PreviewCacheStatus {
    let entries = list_cache_files(cache_dir);
    PreviewCacheStatus {
        directory: cache_dir.to_string_lossy().into_owned(),
        files: entries.len(),
        bytes: entries.iter().map(|(_, _, len)| *len).sum(),
        limit_bytes: cache_limit_bytes(),
    }
}

pub fn clear_preview_cache(cache_dir: &Path) -> Result<PreviewCacheStatus, VediaError> {
    if cache_dir.is_dir() {
        for (path, _, _) in list_cache_files(cache_dir) {
            let _ = fs::remove_file(path);
        }
    }
    Ok(preview_cache_status(cache_dir))
}

struct StreamProbe {
    video_codec: Option<String>,
    audio_codec: Option<String>,
    pix_fmt: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
}

fn probe_streams(source_path: &Path) -> Result<StreamProbe, VediaError> {
    let ffprobe = resolve_binary("ffprobe").ok_or_else(|| {
        VediaError::new("ffprobe_missing", "找不到 ffprobe，无法检查预览兼容性。")
    })?;
    let output = Command::new(ffprobe)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_streams",
            "-show_format",
        ])
        .arg(source_path)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| VediaError::io("检查素材编码", e))?;
    if !output.status.success() {
        return Err(VediaError::new(
            "invalid_media",
            format!("无法读取 {}", source_path.display()),
        ));
    }
    let json: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| VediaError::new("invalid_media", e.to_string()))?;
    let mut probe = StreamProbe {
        video_codec: None,
        audio_codec: None,
        pix_fmt: None,
        width: None,
        height: None,
    };
    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        for stream in streams {
            match stream.get("codec_type").and_then(|c| c.as_str()) {
                Some("video") if probe.video_codec.is_none() => {
                    probe.video_codec = stream
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    probe.pix_fmt = stream
                        .get("pix_fmt")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    probe.width = stream.get("width").and_then(|v| v.as_u64()).map(|v| v as u32);
                    probe.height = stream
                        .get("height")
                        .and_then(|v| v.as_u64())
                        .map(|v| v as u32);
                }
                Some("audio") if probe.audio_codec.is_none() => {
                    probe.audio_codec = stream
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                }
                _ => {}
            }
        }
    }
    Ok(probe)
}

fn likely_playable(path: &Path, probe: &StreamProbe) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "mkv" | "avi" | "flv" | "ts" | "mts" | "m2ts") {
        return false;
    }
    let codec = probe.video_codec.as_deref().unwrap_or("");
    let pix = probe.pix_fmt.as_deref().unwrap_or("");
    let codec_ok = matches!(
        codec,
        "h264" | "vp8" | "vp9" | "av1" | "hev1" | "hvc1" | "hevc"
    );
    let pix_ok = pix.is_empty() || pix == "yuv420p" || pix == "yuvj420p" || pix == "nv12";
    codec_ok && pix_ok
}

fn cache_key(path: &Path) -> Result<String, VediaError> {
    let meta = fs::metadata(path).map_err(|e| VediaError::io("读取素材信息", e))?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in path.to_string_lossy().as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    Ok(format!("{hash:016x}-{}-{modified}", meta.len()))
}

fn list_cache_files(cache_dir: &Path) -> Vec<(PathBuf, SystemTime, u64)> {
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return files;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("mp4") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            files.push((
                path,
                meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                meta.len(),
            ));
        }
    }
    files
}

fn enforce_cache_limits(cache_dir: &Path) -> Result<(), VediaError> {
    let mut files = list_cache_files(cache_dir);
    files.sort_by_key(|(_, modified, _)| *modified);
    let mut total: u64 = files.iter().map(|(_, _, len)| *len).sum();
    let limit = cache_limit_bytes();
    while files.len() > MAX_CACHE_FILES || total > limit {
        let Some((path, _, len)) = files.first().cloned() else {
            break;
        };
        let _ = fs::remove_file(&path);
        total = total.saturating_sub(len);
        files.remove(0);
    }
    Ok(())
}

fn touch(path: &Path) {
    let now = filetime_now();
    let _ = fs::File::open(path).and_then(|file| file.set_modified(now));
}

fn filetime_now() -> SystemTime {
    SystemTime::now()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timeutil::new_id;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vedia-preview-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn preview_proxy_is_h264_cached_and_clearable() {
        let dir = temp_dir();
        let ffmpeg = resolve_binary("ffmpeg").expect("requires FFmpeg on PATH");
        let source = dir.join("源片 clip.mkv");
        let status = Command::new(&ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=640x360:d=1:r=25",
                "-c:v",
                "mpeg4",
                "-y",
            ])
            .arg(&source)
            .status()
            .unwrap();
        assert!(status.success());

        let inspect = inspect_preview(&source).unwrap();
        assert!(!inspect.likely_webview_playable);
        assert!(inspect.diagnostic.contains("轻量"));

        let cache = dir.join("cache");
        let first = prepare_preview_proxy(&source, &cache).unwrap();
        assert!(!first.reused);
        assert!(Path::new(&first.preview_path).is_file());
        let codec = Command::new(resolve_binary("ffprobe").unwrap())
            .args([
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=codec_name",
                "-of",
                "csv=p=0",
            ])
            .arg(&first.preview_path)
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&codec.stdout).trim(), "h264");

        let second = prepare_preview_proxy(&source, &cache).unwrap();
        assert!(second.reused);
        assert_eq!(second.preview_path, first.preview_path);

        let status = preview_cache_status(&cache);
        assert_eq!(status.files, 1);
        assert!(status.bytes > 0);
        let cleared = clear_preview_cache(&cache).unwrap();
        assert_eq!(cleared.files, 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
