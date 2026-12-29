//! Read an original on the active cut through a local descriptor. Single
//! frames and storyboard sheets use the same timing and display geometry.
mod raster;
pub(crate) mod storyboard;

use super::{
    capture, details, geometry, graph, partial::Partial, resolve_binary, sources, thumbnail,
};
use crate::{
    documents::protect_sources,
    error::VediaError,
    model::{AssembledShot, AssetKind, Project, ProjectSettings},
    project_io::validate_project,
    timeutil::{checked_fps, ffmpeg_rate},
};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::Duration,
};

fn failed(message: &str) -> VediaError {
    VediaError::new("still_export", message)
}

fn changed() -> VediaError {
    failed("导出期间原片已被更改或移动，请检查素材后重试。")
}

struct Frame {
    source: PathBuf,
    stamp: u64,
    format: &'static str,
    width: u32,
    height: u32,
    timing: String,
    required_us: Option<i64>,
}

fn plan(project: &Project, playhead_us: i64) -> Result<Frame, VediaError> {
    validate_project(project)?;
    let settings = &project.settings;
    let (width, height) = (settings.width, settings.height);
    if width.max(height) > 8192 || u64::from(width) * u64::from(height) > 4096 * 4096 {
        return Err(failed(
            "PNG 单边最多 8192 像素，画面总像素不能超过 4096 × 4096。",
        ));
    }

    plan_frame(settings, playhead_us, shot_at(project, playhead_us)?)
}

fn shot_at(project: &Project, playhead_us: i64) -> Result<AssembledShot, VediaError> {
    // At a cut choose the next shot. At the exclusive end retain the last.
    let range = playhead_us.saturating_sub(1)..playhead_us.saturating_add(1);
    let (mut shots, duration) = project.assemble_episode_range(Some(range));
    if !(0..=duration).contains(&playhead_us) {
        return Err(failed("播放头已超出当前集。"));
    }
    shots
        .pop()
        .ok_or_else(|| failed("播放头处没有可导出的画面。"))
}

// Callers validate the project once per IPC snapshot. A board uses its own
// bounded output dimensions without ever allocating the project canvas.
fn plan_frame(
    settings: &ProjectSettings,
    playhead_us: i64,
    shot: AssembledShot,
) -> Result<Frame, VediaError> {
    let empty = || failed("播放头处没有可导出的画面。");
    let take = shot.picture_take.ok_or_else(empty)?;
    let asset = shot.picture_asset.ok_or_else(empty)?;
    let source = PathBuf::from(asset.source_path);
    let format = match (
        asset.kind,
        source
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
    ) {
        (AssetKind::Image, "png") => "png_pipe",
        (AssetKind::Image, "jpg" | "jpeg") => "jpeg_pipe",
        (AssetKind::Image, "webp") => "webp_pipe",
        (AssetKind::Image, "bmp") => "bmp_pipe",
        (AssetKind::Video, "mp4" | "mov" | "m4v") => "mov",
        (AssetKind::Video, "webm" | "mkv") => "matroska",
        (AssetKind::Video, "avi") => "avi",
        _ => return Err(failed("当前素材格式不支持导出 PNG，请重新连接原片。")),
    };
    let stamp = source
        .is_absolute()
        .then(|| sources::read_stamp(&source))
        .flatten()
        .ok_or_else(|| failed("找不到当前镜头的本地原片，请重新连接素材。"))?;

    // Quantize the two absolute cuts and the source in-point independently,
    // just like the movie renderer. Never round a relative time difference.
    let (num, den) = checked_fps(&settings.fps)
        .filter(|(n, d)| (*n).max(*d) <= i64::from(i32::MAX))
        .ok_or_else(|| failed("工程帧率无效，无法定位当前帧。"))?;
    let num = i128::from(num);
    let unit = i128::from(den) * 1_000_000;
    let at = |us: i64| (i128::from(us) * num + unit / 2) / unit;
    let start = at(shot.timeline_start_us);
    let last = at(shot.timeline_start_us + shot.duration_us) - 1;
    if last < start {
        return Err(failed("当前镜头在工程帧率下不足一帧。"));
    }
    let (timing, required_us) = if asset.kind == AssetKind::Video {
        let index = at(take.trim_in_us) + at(playhead_us).min(last) - start;
        let sample_us = ((2 * index + 1) * unit / (2 * num)).min(i128::from(take.trim_out_us));
        (
            graph::picture_timing(take.trim_out_us, &ffmpeg_rate(&settings.fps), index, 1),
            Some(sample_us as i64),
        )
    } else {
        // Still-image density tags describe printing, not pixel aspect.
        ("setsar=1".into(), None)
    };
    Ok(Frame {
        source,
        stamp,
        format,
        width: settings.width,
        height: settings.height,
        timing,
        required_us,
    })
}

impl Frame {
    fn unchanged(&self) -> Result<(), VediaError> {
        if sources::read_stamp(&self.source) != Some(self.stamp) {
            return Err(changed());
        }
        Ok(())
    }

    fn inspect(&self, source: &mut File, cancel: &AtomicBool) -> Option<(i64, Option<Partial>)> {
        if let Some(info) = details::cached(self.stamp) {
            return Some((info.duration_us, info.partial));
        }
        let mut cmd = Command::new(resolve_binary("ffprobe")?);
        cmd.args([
            "-v",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "fd",
            "-f",
            self.format,
        ]);
        if self.format == "mov" {
            cmd.args(["-enable_drefs", "0", "-use_absolute_path", "0"]);
        }
        cmd.args([
            "-fd",
            "0",
            "-show_entries",
            concat!(
                "format=duration,start_time:stream=codec_type,start_time,duration:",
                "stream_disposition=attached_pic,timed_thumbnails,still_image"
            ),
            "-of",
            "json",
            "-i",
            "fd:",
        ])
        .stdin(Stdio::from(source.try_clone().ok()?));
        let value: serde_json::Value =
            capture::read(cmd, cancel, Duration::from_secs(6), |pipe| {
                serde_json::from_reader(pipe.take(1024 * 1024)).ok()
            })?;
        let duration = details::duration_us(&value["format"])?;
        Some((duration, Partial::inspect(source, self.format, &value)))
    }

    fn rgb(&self, cancel: &AtomicBool) -> Result<Vec<u8>, VediaError> {
        self.unchanged()?;
        let mut source = File::open(&self.source).map_err(|e| VediaError::io("读取原片", e))?;
        let meta = source
            .metadata()
            .map_err(|e| VediaError::io("检查原片", e))?;
        if !meta.is_file() || super::source_stamp(&self.source, &meta).ok() != Some(self.stamp) {
            return Err(changed());
        }
        // tpad holds a legitimate last frame, but must never disguise a
        // source which was replaced by a shorter clip at the same path.
        if let Some(required) = self.required_us {
            let (duration, partial) = self
                .inspect(&mut source, cancel)
                .ok_or_else(|| failed("无法核验原片时长，请检查素材和媒体工具。"))?;
            if duration.saturating_add(1000) < required {
                return Err(failed("原片已短于所选位置，请检查素材或重新连接。"));
            }
            // An interrupted copy can advertise its full duration. Verify
            // packet coverage only for the requested picture, never audio.
            if let Some(partial) = partial {
                let ffprobe = resolve_binary("ffprobe")
                    .ok_or_else(|| failed("找不到 FFprobe，无法核验原片。"))?;
                if !partial.covers(&ffprobe, &mut source, [required, 0], cancel) {
                    return Err(VediaError::new(
                        "incomplete_video",
                        "原片未完整复制到这一帧。请重新复制原片，或选择更早的画面。",
                    ));
                }
            }
        }

        let ffmpeg =
            resolve_binary("ffmpeg").ok_or_else(|| failed("找不到 FFmpeg，无法导出当前帧。"))?;
        let mut cmd = thumbnail::input(&ffmpeg, &mut source, self.format)
            .ok_or_else(|| failed("无法读取当前原片。"))?;
        let (w, h) = (self.width, self.height);
        // Multiply alpha before resizing so transparent source colours
        // cannot bleed into the edge of a shape on the black matte.
        let color = ":flags=lanczos,format=rgb24";
        let fit = if w % 2 == 0 && h % 2 == 0 {
            geometry::canvas(w, h, color)
        } else {
            // PNG can retain a custom odd canvas. Clamp the rounded inner
            // picture so the last pixel is never cropped or stretched off it.
            format!("scale='min({w},max(2,round(min({w},{h}*dar)/2)*2))':'min({h},max(2,round(min({h},{w}/dar)/2)*2))'{color},setsar=1,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2")
        };
        cmd.args([
            "-map",
            if self.required_us.is_some() {
                "0:V:0"
            } else {
                "0:v:0"
            },
            "-an",
            "-sn",
            "-dn",
            "-vf",
            &format!("{},format=gbrap,premultiply=inplace=1,{fit}", self.timing),
            "-frames:v",
            "1",
            "-fps_mode",
            "passthrough",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "-threads",
            "1",
            "pipe:1",
        ]);
        let bytes = w as usize * h as usize * 3;
        capture::read(cmd, cancel, Duration::from_secs(20), |pipe| {
            let mut data = Vec::new();
            // Read only the single expected picture plus an overrun byte.
            // No large buffer initialization can delay a cancelled process.
            data.try_reserve_exact(bytes + 1).ok()?;
            let n = pipe.take((bytes + 1) as u64).read_to_end(&mut data).ok()?;
            (n == bytes).then_some(data)
        })
        .ok_or_else(|| failed("原片读取失败或超过 20 秒，请确认素材完整并可解码。"))
    }

    fn save(&self, project: &Project, target: &Path) -> Result<(), VediaError> {
        protect_sources(project, target)?;
        raster::save_new(
            target,
            || {
                Ok(raster::Raster::rgb(
                    self.width,
                    self.height,
                    self.rgb(&AtomicBool::new(false))?,
                ))
            },
            || self.unchanged(),
        )
    }
}

fn suggested(name: &str) -> &str {
    raster::suggested(name, "当前帧.png")
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn export_still(
    app: tauri::AppHandle,
    project: Project,
    playhead_us: i64,
    file_name: String,
) -> Result<Option<String>, VediaError> {
    // The dialog plugin dispatches the native panel to the main thread.
    // Only its result and local image processing block this worker.
    tauri::async_runtime::spawn_blocking(move || {
        let frame = plan(&project, playhead_us)?;
        let Some(path) = raster::destination(
            &app,
            "导出当前帧 PNG · 不含字幕和批注",
            suggested(&file_name),
        )?
        else {
            return Ok(None);
        };
        frame.save(&project, &path)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| failed("导出当前帧时发生错误，请重试。"))?
}

#[cfg(test)]
mod tests;
