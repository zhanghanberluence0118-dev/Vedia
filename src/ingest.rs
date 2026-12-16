use crate::derive;
use crate::error::VediaError;
use crate::model::{Asset, AssetKind, Project};
use crate::probe::probe_file;
use crate::source::AssetSource;
use crate::subtitles::parse_subtitle;
use crate::timeutil::{self, us_to_ffmpeg};
use crate::tools::run_command;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

pub struct PreparedImport {
    pub asset: Asset,
    pub cues: Vec<crate::model::SubtitleCue>,
    pub reused: bool,
}

pub fn max_bytes(kind: AssetKind) -> u64 {
    match kind {
        AssetKind::Video => 2 * 1024 * 1024 * 1024,
        AssetKind::Image => 50 * 1024 * 1024,
        AssetKind::Audio => 500 * 1024 * 1024,
        AssetKind::Subtitle => 5 * 1024 * 1024,
    }
}

pub fn check_size(kind: AssetKind, bytes: u64) -> Result<(), VediaError> {
    let limit = max_bytes(kind);
    if bytes == 0 {
        return Err(VediaError::new("empty_file", "文件是空的"));
    }
    if bytes > limit {
        return Err(VediaError::new(
            "file_too_large",
            format!(
                "文件有 {} MB，超过了这一阶段的上限 {} MB。",
                bytes / (1024 * 1024),
                limit / (1024 * 1024)
            ),
        ));
    }
    Ok(())
}

pub fn classify(file_name: &str) -> Result<(AssetKind, String), VediaError> {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let kind = match ext.as_str() {
        "mp4" | "mov" | "mkv" | "webm" | "avi" => AssetKind::Video,
        "jpg" | "jpeg" | "png" | "webp" => AssetKind::Image,
        "wav" | "mp3" | "m4a" | "aac" | "flac" => AssetKind::Audio,
        "srt" | "vtt" | "ass" => AssetKind::Subtitle,
        _ => {
            return Err(VediaError::new(
                "unsupported_extension",
                format!(
                    "不支持的扩展名 .{ext}。视频：mp4、mov、mkv、webm、avi；图片：jpg、jpeg、png、webp；音频：wav、mp3、m4a、aac、flac；字幕：srt、vtt、ass。"
                ),
            ))
        }
    };
    Ok((kind, ext))
}

pub fn prepare(
    project_dir: &Path,
    project: &Project,
    source_path: &Path,
    source: AssetSource,
    _fps: &str,
) -> Result<PreparedImport, VediaError> {
    if matches!(source, AssetSource::Generated) {
        return Err(VediaError::new(
            "generation_not_connected",
            "不能把外部生成结果直接登记进来。第一阶段不连接生成平台。",
        ));
    }
    let original_name = source_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("media")
        .to_string();
    let (kind, ext) = classify(&original_name)?;
    let meta = fs::metadata(source_path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            VediaError::new("not_found", "找不到要导入的文件")
        } else {
            VediaError::io("读取文件", err)
        }
    })?;
    check_size(kind, meta.len())?;
    let sha256 = hash_file(source_path)?;
    if let Some(existing) = project.assets.iter().find(|asset| asset.sha256 == sha256) {
        let cues = if kind == AssetKind::Subtitle {
            read_cues(source_path, &ext)?
        } else {
            Vec::new()
        };
        return Ok(PreparedImport {
            asset: existing.clone(),
            cues,
            reused: true,
        });
    }
    let cues = if kind == AssetKind::Subtitle {
        read_cues(source_path, &ext)?
    } else {
        Vec::new()
    };
    let mut probe = if kind == AssetKind::Subtitle {
        None
    } else {
        Some(probe_file(source_path)?)
    };
    if let Some(info) = probe.as_mut() {
        match kind {
            AssetKind::Video if !info.has_video => {
                return Err(VediaError::new("probe_failed", "这个视频文件里没有视频流"));
            }
            AssetKind::Audio if !info.has_audio => {
                return Err(VediaError::new("probe_failed", "这个音频文件里没有音轨"));
            }
            AssetKind::Video | AssetKind::Audio if info.duration_us.unwrap_or(0) <= 0 => {
                return Err(VediaError::new("probe_failed", "探测不到时长，已拒绝导入"));
            }
            AssetKind::Image => {
                info.duration_us = None;
                info.has_audio = false;
            }
            _ => {}
        }
    }
    let id = timeutil::new_id();
    let file_name = sanitize_file_name(&original_name);
    let relative_path = format!("media/{id}/{file_name}");
    let dest = project_dir.join(&relative_path);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|err| VediaError::io("创建素材目录", err))?;
    }
    fs::copy(source_path, &dest).map_err(|err| VediaError::io("复制进项目", err))?;
    let mut asset = Asset {
        id,
        relative_path,
        original_name,
        kind,
        sha256,
        bytes: meta.len(),
        source,
        external_provider: None,
        external_job_id: None,
        external_asset_id: None,
        probe,
        derived: Default::default(),
    };
    derive::mark_pending(&mut asset);
    Ok(PreparedImport {
        asset,
        cues,
        reused: false,
    })
}

fn read_cues(path: &Path, ext: &str) -> Result<Vec<crate::model::SubtitleCue>, VediaError> {
    let text = fs::read_to_string(path).map_err(|_| {
        VediaError::new(
            "invalid_subtitle",
            "字幕需要 UTF-8 文本。第一阶段不识别其他编码。",
        )
    })?;
    parse_subtitle(&text, ext)
}

pub fn hash_file(path: &Path) -> Result<String, VediaError> {
    hash_file_with(path, &|_, _| {})
}

pub fn hash_file_with(path: &Path, progress: &dyn Fn(u64, u64)) -> Result<String, VediaError> {
    let total = fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    let mut file = File::open(path).map_err(|err| VediaError::io("读取文件", err))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut done = 0u64;
    let mut reported = 0u64;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|err| VediaError::io("读取文件", err))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        done += n as u64;
        if done == total || done - reported >= 1024 * 1024 {
            progress(done, total);
            reported = done;
        }
    }
    progress(done, total);
    Ok(format!("{:x}", hasher.finalize()))
}

/// Hash, probe, and move a file that already sits in the project tree.
/// On failure the staged file is removed. A matching sha reuses the existing asset.
pub fn adopt_staged(
    project_dir: &Path,
    project: &Project,
    staged_path: &Path,
    original_name: &str,
    source: AssetSource,
    progress: &dyn Fn(u64, u64),
) -> Result<PreparedImport, VediaError> {
    let fail = |err: VediaError| {
        let _ = fs::remove_file(staged_path);
        err
    };
    if matches!(source, AssetSource::Generated) {
        return Err(fail(VediaError::new(
            "generation_not_connected",
            "不能把外部生成结果直接登记进来。这一阶段不连接生成平台。",
        )));
    }
    let (kind, ext) = classify(original_name).map_err(fail)?;
    let meta = fs::metadata(staged_path).map_err(|err| {
        fail(if err.kind() == std::io::ErrorKind::NotFound {
            VediaError::new("not_found", "找不到要导入的文件")
        } else {
            VediaError::io("读取文件", err)
        })
    })?;
    check_size(kind, meta.len()).map_err(fail)?;
    let sha256 = hash_file_with(staged_path, progress).map_err(fail)?;
    if let Some(existing) = project.assets.iter().find(|asset| asset.sha256 == sha256) {
        let cues = if kind == AssetKind::Subtitle {
            read_cues(staged_path, &ext).map_err(fail)?
        } else {
            Vec::new()
        };
        let _ = fs::remove_file(staged_path);
        return Ok(PreparedImport {
            asset: existing.clone(),
            cues,
            reused: true,
        });
    }
    let cues = if kind == AssetKind::Subtitle {
        read_cues(staged_path, &ext).map_err(fail)?
    } else {
        Vec::new()
    };
    let mut probe = if kind == AssetKind::Subtitle {
        None
    } else {
        Some(probe_file(staged_path).map_err(fail)?)
    };
    if let Some(info) = probe.as_mut() {
        match kind {
            AssetKind::Video if !info.has_video => {
                return Err(fail(VediaError::new(
                    "probe_failed",
                    "这个视频文件里没有视频流",
                )));
            }
            AssetKind::Audio if !info.has_audio => {
                return Err(fail(VediaError::new(
                    "probe_failed",
                    "这个音频文件里没有音轨",
                )));
            }
            AssetKind::Video | AssetKind::Audio if info.duration_us.unwrap_or(0) <= 0 => {
                return Err(fail(VediaError::new(
                    "probe_failed",
                    "探测不到时长，已拒绝导入",
                )));
            }
            AssetKind::Image => {
                info.duration_us = None;
                info.has_audio = false;
            }
            _ => {}
        }
    }
    let id = timeutil::new_id();
    let file_name = sanitize_file_name(original_name);
    let relative_path = format!("media/{id}/{file_name}");
    let dest = project_dir.join(&relative_path);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|err| fail(VediaError::io("创建素材目录", err)))?;
    }
    move_into_place(staged_path, &dest).map_err(fail)?;
    let mut asset = Asset {
        id,
        relative_path,
        original_name: original_name.to_string(),
        kind,
        sha256,
        bytes: meta.len(),
        source,
        external_provider: None,
        external_job_id: None,
        external_asset_id: None,
        probe,
        derived: Default::default(),
    };
    derive::mark_pending(&mut asset);
    Ok(PreparedImport {
        asset,
        cues,
        reused: false,
    })
}

fn move_into_place(from: &Path, dest: &Path) -> Result<(), VediaError> {
    match fs::rename(from, dest) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::CrossesDevices => {
            fs::copy(from, dest).map_err(|err| VediaError::io("复制进项目", err))?;
            let _ = fs::remove_file(from);
            Ok(())
        }
        Err(err) => Err(VediaError::io("放入素材库", err)),
    }
}

pub fn sanitize_file_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("media");
    let cleaned: String = base
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | '\0' => '_',
            _ => ch,
        })
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        "media".to_string()
    } else {
        cleaned.to_string()
    }
}

pub fn safe_color(input: &str) -> Result<String, VediaError> {
    let color = input.trim().to_ascii_lowercase();
    const ALLOWED: &[&str] = &[
        "red", "green", "blue", "white", "black", "orange", "yellow", "gray", "pink", "cyan",
    ];
    if ALLOWED.contains(&color.as_str()) {
        Ok(color)
    } else {
        Err(VediaError::new(
            "invalid_color",
            "测试素材的颜色只能是 red、green、blue、white、black、orange、yellow、gray、pink、cyan。",
        ))
    }
}

pub fn render_mock_file(
    dest: &Path,
    kind: AssetKind,
    color: &str,
    duration_us: i64,
    with_audio: bool,
    width: u32,
    height: u32,
    fps: &str,
) -> Result<(), VediaError> {
    let color = safe_color(color)?;
    let duration_us = duration_us.clamp(200_000, 60_000_000);
    let duration = us_to_ffmpeg(duration_us);
    let rate = timeutil::ffmpeg_rate(fps);
    let mut args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];
    match kind {
        AssetKind::Video => {
            args.extend([
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                format!("color=c={color}:s={width}x{height}:r={rate}:d={duration}"),
            ]);
            if with_audio {
                args.extend([
                    "-f".into(),
                    "lavfi".into(),
                    "-i".into(),
                    format!("sine=frequency=440:sample_rate=48000:duration={duration}"),
                ]);
            }
            args.extend([
                "-shortest".into(),
                "-c:v".into(),
                "mpeg4".into(),
                "-q:v".into(),
                "5".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
            ]);
            if with_audio {
                args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "128k".into()]);
            } else {
                args.push("-an".into());
            }
        }
        AssetKind::Audio => {
            args.extend([
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                format!("sine=frequency=440:sample_rate=48000:duration={duration}"),
                "-c:a".into(),
                "pcm_s16le".into(),
            ]);
        }
        AssetKind::Image => {
            args.extend([
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                format!("color=c={color}:s={width}x{height}:d=1"),
                "-frames:v".into(),
                "1".into(),
            ]);
        }
        AssetKind::Subtitle => {
            return Err(VediaError::new("wrong_kind", "测试素材不能是字幕"));
        }
    }
    args.push(dest.to_string_lossy().into_owned());
    let output = run_command("ffmpeg", &args)?;
    if !output.status.success() || !dest.is_file() {
        let _ = fs::remove_file(dest);
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(VediaError::new(
            "mock_failed",
            format!("生成本地测试素材失败：{}", detail.trim()),
        ));
    }
    Ok(())
}

pub fn mock_extension(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::Video => "mp4",
        AssetKind::Audio => "wav",
        AssetKind::Image => "png",
        AssetKind::Subtitle => "srt",
    }
}

pub fn temp_mock_path(label: &str, kind: AssetKind) -> PathBuf {
    let name = sanitize_file_name(&format!("{label}.{}", mock_extension(kind)));
    std::env::temp_dir().join(format!("vedia-mock-{}-{name}", timeutil::new_id()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unknown_extension_and_oversize_image() {
        let err = classify("poster.gif").unwrap_err();
        assert_eq!(err.code, "unsupported_extension");
        let err = check_size(AssetKind::Image, 51 * 1024 * 1024).unwrap_err();
        assert_eq!(err.code, "file_too_large");
    }
}
