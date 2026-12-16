use crate::error::VediaError;
use crate::model::{safe_relative, AssetKind, DerivedStatus, Project, TrackKind};
use crate::probe::path_arg;
use crate::timeutil::us_to_ffmpeg;
use crate::tools::run_command;
use std::fs;
use std::path::Path;
use std::sync::Mutex;

/// One frame grab at a time, so scrubbing cannot pile up ffmpeg processes.
static FRAME_GATE: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone)]
pub struct Located {
    pub clip_id: Option<String>,
    pub asset_id: Option<String>,
    pub source_us: i64,
    pub hold: bool,
    pub generated: Option<String>,
}

pub fn locate(project: &Project, us: i64) -> Result<Located, VediaError> {
    let episode = &project.episodes[project.active_index()?];
    let track = episode.track(TrackKind::Picture)?;
    for clip in &track.clips {
        if !clip.enabled {
            continue;
        }
        let end = clip.timeline_start_us + clip.timeline_duration_us;
        if us >= clip.timeline_start_us && us < end {
            let mut source = clip.source_in_us + (us - clip.timeline_start_us);
            let mut hold =
                clip.hold_last_frame && source >= clip.source_out_us.saturating_sub(1_000);
            if source >= clip.source_out_us {
                source = clip
                    .source_out_us
                    .saturating_sub(1_000)
                    .max(clip.source_in_us);
                hold = true;
            }
            return Ok(Located {
                clip_id: Some(clip.id.clone()),
                asset_id: clip.asset_id.clone(),
                source_us: source,
                hold,
                generated: clip.generated.clone(),
            });
        }
    }
    Ok(Located {
        clip_id: None,
        asset_id: None,
        source_us: 0,
        hold: false,
        generated: Some("black".into()),
    })
}

/// Preview stills stay small enough to come back while a proxy is still encoding.
pub fn scrub_pixels(width: u32, height: u32) -> (u32, u32) {
    let width = width.max(2);
    let height = height.max(2);
    let max = 640u32;
    let (mut w, mut h) = if width >= height {
        let w = max.min(width);
        let h = ((w as u64 * height as u64) / width as u64).max(2) as u32;
        (w, h)
    } else {
        let h = max.min(height);
        let w = ((h as u64 * width as u64) / height as u64).max(2) as u32;
        (w, h)
    };
    w -= w % 2;
    h -= h % 2;
    (w.max(2), h.max(2))
}

pub fn write_frame(
    project: &Project,
    dir: &Path,
    us: i64,
    dest: &Path,
) -> Result<Located, VediaError> {
    write_sized(
        project,
        dir,
        us,
        dest,
        project.settings.width,
        project.settings.height,
    )
}

/// A smaller still for dragging while the proxy and filmstrip are still missing.
pub fn write_scrub_frame(
    project: &Project,
    dir: &Path,
    us: i64,
    dest: &Path,
) -> Result<Located, VediaError> {
    let (width, height) = scrub_pixels(project.settings.width, project.settings.height);
    write_sized(project, dir, us, dest, width, height)
}

fn write_sized(
    project: &Project,
    dir: &Path,
    us: i64,
    dest: &Path,
    width: u32,
    height: u32,
) -> Result<Located, VediaError> {
    let _gate = FRAME_GATE.lock().unwrap_or_else(|err| err.into_inner());
    let hit = locate(project, us)?;
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|err| VediaError::io("创建预览目录", err))?;
    }
    let fast = if width < project.settings.width || height < project.settings.height {
        "flags=fast_bilinear:"
    } else {
        ""
    };
    let vf = format!(
        "scale={width}:{height}:{fast}force_original_aspect_ratio=decrease:force_divisible_by=2,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
    );
    let mut args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];
    if hit.asset_id.is_none() {
        args.extend([
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            format!("color=c=black:s={width}x{height}:d=0.08"),
            "-frames:v".into(),
            "1".into(),
            "-update".into(),
            "1".into(),
            path_arg(dest),
        ]);
    } else {
        let asset = project.asset(hit.asset_id.as_deref().unwrap())?;
        let media = if asset.derived.proxy_status == DerivedStatus::Ready {
            if let Some(proxy) = asset.derived.proxy.as_deref() {
                let proxy_path = dir.join(safe_relative(proxy)?);
                if proxy_path.is_file() {
                    proxy_path
                } else {
                    dir.join(safe_relative(&asset.relative_path)?)
                }
            } else {
                dir.join(safe_relative(&asset.relative_path)?)
            }
        } else {
            dir.join(safe_relative(&asset.relative_path)?)
        };
        if !media.is_file() {
            return Err(VediaError::new(
                "missing_media",
                format!("预览时找不到素材：{}", asset.original_name),
            ));
        }
        if asset.kind == AssetKind::Image {
            args.extend(["-i".into(), path_arg(&media)]);
        } else {
            args.extend([
                "-ss".into(),
                us_to_ffmpeg(hit.source_us),
                "-i".into(),
                path_arg(&media),
                "-map".into(),
                "0:v:0".into(),
            ]);
        }
        args.extend([
            "-frames:v".into(),
            "1".into(),
            "-vf".into(),
            vf,
            "-update".into(),
            "1".into(),
            path_arg(dest),
        ]);
    }
    let output = run_command("ffmpeg", &args)?;
    if !output.status.success() || !dest.is_file() {
        let detail = String::from_utf8_lossy(&output.stderr);
        let _ = fs::remove_file(dest);
        return Err(VediaError::new(
            "preview_failed",
            format!("抽帧失败：{}", detail.trim()),
        ));
    }
    Ok(hit)
}

#[cfg(test)]
mod tests {
    use super::scrub_pixels;

    #[test]
    fn scrub_stills_stay_within_a_small_even_frame() {
        assert_eq!(scrub_pixels(1920, 1080), (640, 360));
        assert_eq!(scrub_pixels(1080, 1920), (360, 640));
        assert_eq!(scrub_pixels(640, 360), (640, 360));
        let (w, h) = scrub_pixels(1, 1);
        assert!(w <= 640 && h <= 640 && w % 2 == 0 && h % 2 == 0);
    }
}
