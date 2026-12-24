use crate::error::VediaError;
use crate::model::{Asset, AssetKind, DerivedStatus};
use crate::probe::path_arg;
use crate::timeutil::{frame_duration_us, us_to_ffmpeg};
use crate::tools::{self, run_command, run_ffmpeg_progress};
use std::fs;
use std::path::Path;

pub fn asset_needs_derived(asset: &Asset) -> bool {
    status_pending(asset.derived.thumbnail_status)
        || status_pending(asset.derived.waveform_status)
        || status_pending(asset.derived.proxy_status)
}

fn status_pending(status: DerivedStatus) -> bool {
    status == DerivedStatus::Pending
}

/// Marks derived files as pending so import can return before ffmpeg finishes.
pub fn mark_pending(asset: &mut Asset) {
    asset.derived.thumbnail = None;
    asset.derived.thumbnail_error = None;
    asset.derived.waveform = None;
    asset.derived.waveform_error = None;
    asset.derived.proxy = None;
    asset.derived.proxy_error = None;
    asset.derived.strip_count = 0;
    asset.derived.strip_step_us = 0;
    match asset.kind {
        AssetKind::Video => {
            asset.derived.thumbnail_status = DerivedStatus::Pending;
            asset.derived.waveform_status = if asset.probe.as_ref().is_some_and(|p| p.has_audio) {
                DerivedStatus::Pending
            } else {
                DerivedStatus::NotApplicable
            };
            asset.derived.proxy_status = DerivedStatus::Pending;
        }
        AssetKind::Image => {
            asset.derived.thumbnail_status = DerivedStatus::Pending;
            asset.derived.waveform_status = DerivedStatus::NotApplicable;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
        }
        AssetKind::Audio => {
            asset.derived.thumbnail_status = DerivedStatus::NotApplicable;
            asset.derived.waveform_status = DerivedStatus::Pending;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
        }
        AssetKind::Subtitle => {
            asset.derived.thumbnail_status = DerivedStatus::NotApplicable;
            asset.derived.waveform_status = DerivedStatus::NotApplicable;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
        }
    }
}

pub fn generate(
    project_dir: &Path,
    asset: &mut Asset,
    fps: &str,
    stop_before_proxy: bool,
    progress: &dyn Fn(&str, f32),
    commit: &dyn Fn(&crate::model::DerivedFiles),
) -> Result<(), VediaError> {
    let source = project_dir.join(&asset.relative_path);
    for sub in ["cache/thumbs", "cache/waves", "cache/proxies", "cache/strips"] {
        fs::create_dir_all(project_dir.join(sub))
            .map_err(|err| VediaError::io("创建缓存目录", err))?;
    }

    match asset.kind {
        AssetKind::Video => {
            progress("thumbnail", 0.05);
            thumb_video(project_dir, asset, &source)?;
            commit(&asset.derived);
            progress("thumbnail", 0.15);
            progress("strip", 0.2);
            filmstrip(project_dir, asset, &source)?;
            commit(&asset.derived);
            if stop_before_proxy && asset.derived.strip_count > 0 {
                progress("strip", 0.4);
                return Ok(());
            }
            if asset.probe.as_ref().is_some_and(|p| p.has_audio) {
                progress("waveform", 0.45);
                waveform(project_dir, asset, &source)?;
            } else {
                asset.derived.waveform_status = DerivedStatus::NotApplicable;
            }
            commit(&asset.derived);
            progress("proxy", 0.55);
            proxy_video(project_dir, asset, &source, fps, progress)?;
            commit(&asset.derived);
            progress("done", 1.0);
        }
        AssetKind::Image => {
            progress("thumbnail", 0.2);
            thumb_image(project_dir, asset, &source)?;
            asset.derived.waveform_status = DerivedStatus::NotApplicable;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
            commit(&asset.derived);
            progress("done", 1.0);
        }
        AssetKind::Audio => {
            asset.derived.thumbnail_status = DerivedStatus::NotApplicable;
            progress("waveform", 0.3);
            waveform(project_dir, asset, &source)?;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
            commit(&asset.derived);
            progress("done", 1.0);
        }
        AssetKind::Subtitle => {
            asset.derived.thumbnail_status = DerivedStatus::NotApplicable;
            asset.derived.waveform_status = DerivedStatus::NotApplicable;
            asset.derived.proxy_status = DerivedStatus::NotApplicable;
            commit(&asset.derived);
            progress("done", 1.0);
        }
    }
    Ok(())
}

fn thumb_video(project_dir: &Path, asset: &mut Asset, source: &Path) -> Result<(), VediaError> {
    let rel = format!("cache/thumbs/{}.jpg", asset.id);
    let dest = project_dir.join(&rel);
    if file_nonempty(&dest) {
        asset.derived.thumbnail = Some(rel);
        asset.derived.thumbnail_status = DerivedStatus::Ready;
        asset.derived.thumbnail_error = None;
        return Ok(());
    }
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
    if file_nonempty(&dest) {
        asset.derived.thumbnail = Some(rel);
        asset.derived.thumbnail_status = DerivedStatus::Ready;
        asset.derived.thumbnail_error = None;
        return Ok(());
    }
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
    if file_nonempty(&dest) {
        asset.derived.waveform = Some(rel);
        asset.derived.waveform_status = DerivedStatus::Ready;
        asset.derived.waveform_error = None;
        return Ok(());
    }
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

fn strip_plan(duration_us: i64) -> (i64, u32) {
    let duration = duration_us.max(1);
    let step = (duration / 12).clamp(400_000, 2_000_000);
    let count = ((duration + step - 1) / step).clamp(1, 16) as u32;
    (step, count)
}

fn filmstrip(project_dir: &Path, asset: &mut Asset, source: &Path) -> Result<(), VediaError> {
    let duration = asset
        .probe
        .as_ref()
        .and_then(|probe| probe.duration_us)
        .unwrap_or(0);
    let (step, count) = strip_plan(duration);
    let dir = project_dir.join("cache/strips").join(&asset.id);
    if strip_complete(&dir, count) {
        asset.derived.strip_count = count;
        asset.derived.strip_step_us = step;
        return Ok(());
    }
    if let Err(err) = fs::create_dir_all(&dir) {
        return Err(VediaError::io("创建预览条目录", err));
    }
    let pattern = dir.join("%03d.jpg");
    let args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        path_arg(source),
        "-map".into(),
        "0:v:0".into(),
        "-vf".into(),
        format!("fps=1000000/{step},scale=160:-2"),
        "-frames:v".into(),
        count.to_string(),
        "-start_number".into(),
        "0".into(),
        path_arg(&pattern),
    ];
    let output = run_command("ffmpeg", &args)?;
    if output.status.success() && strip_complete(&dir, count) {
        asset.derived.strip_count = count;
        asset.derived.strip_step_us = step;
    } else {
        asset.derived.strip_count = 0;
        asset.derived.strip_step_us = 0;
    }
    Ok(())
}

fn strip_complete(dir: &Path, count: u32) -> bool {
    count > 0 && (0..count).all(|index| file_nonempty(&dir.join(format!("{index:03}.jpg"))))
}

fn proxy_video(
    project_dir: &Path,
    asset: &mut Asset,
    source: &Path,
    fps: &str,
    progress: &dyn Fn(&str, f32),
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
    if file_nonempty(&dest) {
        asset.derived.proxy = Some(rel);
        asset.derived.proxy_status = DerivedStatus::Ready;
        asset.derived.proxy_error = None;
        return Ok(());
    }
    let rate = crate::timeutil::ffmpeg_rate(fps);
    let _gop = frame_duration_us(fps).max(1);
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
    args.extend(["-progress".into(), "pipe:1".into(), path_arg(&dest)]);
    let duration = asset
        .probe
        .as_ref()
        .and_then(|probe| probe.duration_us)
        .unwrap_or(0);
    let output = run_ffmpeg_progress(&args, duration, &|frac| {
        progress("proxy", 0.55 + 0.43 * frac);
    })?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Asset, AssetKind, ProbeSummary};
    use crate::source::AssetSource;

    fn video(has_audio: bool) -> Asset {
        Asset {
            id: "a".into(),
            relative_path: "media/a/a.mp4".into(),
            original_name: "a.mp4".into(),
            kind: AssetKind::Video,
            sha256: "abc".into(),
            bytes: 10,
            source: AssetSource::LocalImport,
            external_provider: None,
            external_job_id: None,
            external_asset_id: None,
            probe: Some(ProbeSummary {
                container: "mp4".into(),
                duration_us: Some(1_000_000),
                has_video: true,
                has_audio,
                width: Some(320),
                height: Some(240),
                display_width: Some(320),
                display_height: Some(240),
                frame_rate: Some("25/1".into()),
                avg_frame_rate: Some("25/1".into()),
                r_frame_rate: Some("25/1".into()),
                is_variable_frame_rate: false,
                rotation_degrees: 0,
                video_codec: Some("mpeg4".into()),
                audio_codec: if has_audio { Some("aac".into()) } else { None },
                sample_rate: if has_audio { Some(48000) } else { None },
                channels: if has_audio { Some(2) } else { None },
            }),
            derived: Default::default(),
        }
    }

    #[test]
    fn import_marks_video_derived_files_pending() {
        let mut asset = video(true);
        mark_pending(&mut asset);
        assert_eq!(asset.derived.thumbnail_status, DerivedStatus::Pending);
        assert_eq!(asset.derived.waveform_status, DerivedStatus::Pending);
        assert_eq!(asset.derived.proxy_status, DerivedStatus::Pending);
        assert!(asset_needs_derived(&asset));
        let mut silent = video(false);
        mark_pending(&mut silent);
        assert_eq!(silent.derived.waveform_status, DerivedStatus::NotApplicable);
        assert!(asset_needs_derived(&silent));
    }
}
