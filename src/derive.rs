use crate::error::VediaError;
use crate::model::{Asset, AssetKind, DerivedStatus};
use crate::probe::path_arg;
use crate::timeutil::{frame_duration_us, us_to_ffmpeg};
use crate::tools::{self, run_command};
use std::fs;
use std::path::Path;

pub fn generate(project_dir: &Path, asset: &mut Asset, fps: &str) -> Result<(), VediaError> {
    let source = project_dir.join(&asset.relative_path);
    for sub in ["cache/thumbs", "cache/waves", "cache/proxies"] {
        fs::create_dir_all(project_dir.join(sub))
            .map_err(|err| VediaError::io("创建缓存目录", err))?;
    }

    match asset.kind {
        AssetKind::Video => {
            thumb_video(project_dir, asset, &source)?;
            if asset.probe.as_ref().is_some_and(|p| p.has_audio) {
                waveform(project_dir, asset, &source)?;
            } else {
                asset.derived.waveform_status = DerivedStatus::NotApplicable;
            }
            proxy_video(project_dir, asset, &source, fps)?;
        }
        AssetKind::Image => {
            thumb_image(project_dir, asset, &source)?;
            asset.derived.waveform_status = DerivedStatus::NotApplicable;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
        }
        AssetKind::Audio => {
            asset.derived.thumbnail_status = DerivedStatus::NotApplicable;
            waveform(project_dir, asset, &source)?;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
        }
        AssetKind::Subtitle => {
            asset.derived.thumbnail_status = DerivedStatus::NotApplicable;
            asset.derived.waveform_status = DerivedStatus::NotApplicable;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
        }
    }
    Ok(())
}

fn thumb_video(project_dir: &Path, asset: &mut Asset, source: &Path) -> Result<(), VediaError> {
    let rel = format!("cache/thumbs/{}.jpg", asset.id);
    let dest = project_dir.join(&rel);
    let duration = asset
        .probe
        .as_ref()
        .and_then(|p| p.duration_us)
        .unwrap_or(0);
    let at = if duration > 500_000 { 500_000 } else { 0 };
    let args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-ss".into(),
        us_to_ffmpeg(at),
        "-i".into(),
        path_arg(source),
        "-map".into(),
        "0:v:0".into(),
        "-frames:v".into(),
        "1".into(),
        "-vf".into(),
        "scale=320:-2".into(),
        "-update".into(),
        "1".into(),
        path_arg(&dest),
    ];
    finish_image(&args, asset, &rel, &dest, true)
}

fn thumb_image(project_dir: &Path, asset: &mut Asset, source: &Path) -> Result<(), VediaError> {
    let rel = format!("cache/thumbs/{}.jpg", asset.id);
    let dest = project_dir.join(&rel);
    let args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        path_arg(source),
        "-frames:v".into(),
        "1".into(),
        "-vf".into(),
        "scale=320:-2".into(),
        "-update".into(),
        "1".into(),
        path_arg(&dest),
    ];
    finish_image(&args, asset, &rel, &dest, true)
}

fn finish_image(
    args: &[String],
    asset: &mut Asset,
    rel: &str,
    dest: &Path,
    thumb: bool,
) -> Result<(), VediaError> {
    let output = run_command("ffmpeg", args)?;
    if output.status.success()
        && dest.is_file()
        && dest.metadata().map(|m| m.len() > 0).unwrap_or(false)
    {
        if thumb {
            asset.derived.thumbnail = Some(rel.to_string());
            asset.derived.thumbnail_status = DerivedStatus::Ready;
            asset.derived.thumbnail_error = None;
        }
        Ok(())
    } else {
        let err = tail(&output.stderr);
        if thumb {
            asset.derived.thumbnail_status = DerivedStatus::Failed;
            asset.derived.thumbnail_error = Some(err);
        }
        Ok(())
    }
}

fn waveform(project_dir: &Path, asset: &mut Asset, source: &Path) -> Result<(), VediaError> {
    let rel = format!("cache/waves/{}.png", asset.id);
    let dest = project_dir.join(&rel);
    let args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        path_arg(source),
        "-filter_complex".into(),
        "[0:a:0]showwavespic=s=1200x80:split_channels=0:scale=sqrt[w]".into(),
        "-map".into(),
        "[w]".into(),
        "-frames:v".into(),
        "1".into(),
        "-update".into(),
        "1".into(),
        path_arg(&dest),
    ];
    let output = run_command("ffmpeg", &args)?;
    if output.status.success() && dest.is_file() && file_nonempty(&dest) {
        asset.derived.waveform = Some(rel);
        asset.derived.waveform_status = DerivedStatus::Ready;
        asset.derived.waveform_error = None;
    } else {
        asset.derived.waveform_status = DerivedStatus::Failed;
        asset.derived.waveform_error = Some(tail(&output.stderr));
    }
    Ok(())
}

fn proxy_video(
    project_dir: &Path,
    asset: &mut Asset,
    source: &Path,
    fps: &str,
) -> Result<(), VediaError> {
    let tools = tools::current();
    let Some(encoder) = tools.preview_video_encoder.clone() else {
        asset.derived.proxy_status = DerivedStatus::NotApplicable;
        asset.derived.proxy_error =
            Some("没有 VP8/VP9 编码器，跳过预览代理。播放头仍可以抽帧。".into());
        return Ok(());
    };
    let rel = format!("cache/proxies/{}.webm", asset.id);
    let dest = project_dir.join(&rel);
    let rate = crate::timeutil::ffmpeg_rate(fps);
    let gop = frame_duration_us(fps).max(1);
    let _ = gop;
    let mut args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        path_arg(source),
        "-map".into(),
        "0:v:0".into(),
    ];
    let has_audio = asset.probe.as_ref().is_some_and(|p| p.has_audio);
    if has_audio {
        args.extend(["-map".into(), "0:a:0?".into()]);
    }
    args.extend([
        "-vf".into(),
        format!("scale=-2:540,fps={rate}"),
        "-c:v".into(),
        encoder.clone(),
        "-b:v".into(),
        "1M".into(),
        "-deadline".into(),
        "realtime".into(),
        "-cpu-used".into(),
        "8".into(),
    ]);
    if encoder == "libvpx-vp9" {
        args.extend(["-crf".into(), "36".into()]);
    }
    if has_audio {
        if let Some(audio) = tools.preview_audio_encoder {
            args.extend([
                "-c:a".into(),
                audio,
                "-b:a".into(),
                "96k".into(),
                "-ac".into(),
                "2".into(),
                "-ar".into(),
                "48000".into(),
            ]);
        }
    }
    args.push(path_arg(&dest));
    let output = run_command("ffmpeg", &args)?;
    if output.status.success() && file_nonempty(&dest) {
        asset.derived.proxy = Some(rel);
        asset.derived.proxy_status = DerivedStatus::Ready;
        asset.derived.proxy_error = None;
    } else {
        let _ = fs::remove_file(&dest);
        asset.derived.proxy_status = DerivedStatus::Failed;
        asset.derived.proxy_error = Some(tail(&output.stderr));
    }
    Ok(())
}

fn file_nonempty(path: &Path) -> bool {
    fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false)
}

fn tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim();
    if text.chars().count() > 500 {
        text.chars()
            .rev()
            .take(500)
            .collect::<String>()
            .chars()
            .rev()
            .collect()
    } else if text.is_empty() {
        "ffmpeg 没有写出文件".to_string()
    } else {
        text.to_string()
    }
}
