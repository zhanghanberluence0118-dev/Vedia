//! A single full-size frame of the active cut. The sidecar reads a local
//! descriptor only. Neither an output path nor encoded bytes come from IPC.
use super::{
    capture, details, geometry, graph, partial::Partial, publish_new, resolve_binary, sources,
    thumbnail,
};
use crate::{
    documents::protect_sources,
    error::VediaError,
    model::{AssetKind, Project},
    project_io::validate_project,
    timeutil::{checked_fps, ffmpeg_rate, new_id},
};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read},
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

    // At a cut choose the next shot. At the exclusive end retain the last.
    let range = playhead_us.saturating_sub(1)..playhead_us.saturating_add(1);
    let (mut shots, duration) = project.assemble_episode_range(Some(range));
    if !(0..=duration).contains(&playhead_us) {
        return Err(failed("播放头已超出当前集。"));
    }
    let empty = || failed("播放头处没有可导出的画面。");
    let shot = shots.pop().ok_or_else(empty)?;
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
        width,
        height,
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

    fn inspect(&self, source: &mut File) -> Option<(i64, Option<Partial>)> {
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
        let value: serde_json::Value = capture::read(
            cmd,
            &AtomicBool::new(false),
            Duration::from_secs(6),
            |pipe| serde_json::from_reader(pipe.take(1024 * 1024)).ok(),
        )?;
        let duration = details::duration_us(&value["format"])?;
        Some((duration, Partial::inspect(source, self.format, &value)))
    }

    fn rgb(&self) -> Result<Vec<u8>, VediaError> {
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
                .inspect(&mut source)
                .ok_or_else(|| failed("无法核验原片时长，请检查素材和媒体工具。"))?;
            if duration.saturating_add(1000) < required {
                return Err(failed("原片已短于所选位置，请检查素材或重新连接。"));
            }
            // An interrupted copy can advertise its full duration. Verify
            // packet coverage only for the requested picture, never audio.
            if let Some(partial) = partial {
                let ffprobe = resolve_binary("ffprobe")
                    .ok_or_else(|| failed("找不到 FFprobe，无法核验原片。"))?;
                if !partial.covers(
                    &ffprobe,
                    &mut source,
                    [required, 0],
                    &AtomicBool::new(false),
                ) {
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
        let pixels = w as usize * h as usize;
        capture::read(
            cmd,
            &AtomicBool::new(false),
            Duration::from_secs(20),
            |mut pipe| {
                let mut data = vec![0; pixels * 3];
                pipe.read_exact(&mut data).ok()?;
                (pipe.read(&mut [0]).ok()? == 0).then_some(data)
            },
        )
        .ok_or_else(|| failed("原片读取失败或超过 20 秒，请确认素材完整并可解码。"))
    }

    fn encode(&self, out: &mut File, rgb: &[u8]) -> Result<(), png::EncodingError> {
        let mut png = png::Encoder::new(out, self.width, self.height);
        png.set_color(png::ColorType::Rgb);
        png.set_depth(png::BitDepth::Eight);
        png.set_compression(png::Compression::Fast);
        let mut writer = png.write_header()?;
        writer.write_image_data(rgb)?;
        writer.finish()
    }

    fn save(&self, project: &Project, target: &Path) -> Result<(), VediaError> {
        if !target.is_absolute()
            || !target
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
        {
            return Err(failed("请选择本地目录并使用 .png 文件名。"));
        }
        protect_sources(project, target)?;
        match fs::symlink_metadata(target) {
            Ok(_) => {
                return Err(failed(
                    "同名文件已存在。请使用新文件名，当前帧不会覆盖已有文件。",
                ))
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(e) => return Err(VediaError::io("检查保存位置", e)),
        }
        let rgb = self.rgb()?;
        let stage = target.with_file_name(format!(".vedia-frame-{}.part", new_id()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut out = options
            .open(&stage)
            .map_err(|e| VediaError::io("创建 PNG", e))?;
        let result = (|| {
            self.encode(&mut out, &rgb)
                .map_err(|_| failed("无法写入 PNG，请检查磁盘空间。"))?;
            out.sync_all().map_err(|e| VediaError::io("写入 PNG", e))?;
            drop(out);
            self.unchanged()?;
            publish_new(&stage, target).map_err(|e| VediaError::io("保存 PNG", e))
        })();
        if result.is_err() {
            let _ = fs::remove_file(stage);
        }
        result
    }
}

fn suggested(name: &str) -> &str {
    if name.len() <= 240
        && name.ends_with(".png")
        && !name.starts_with('.')
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
    {
        name
    } else {
        "当前帧.png"
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn export_still(
    app: tauri::AppHandle,
    project: Project,
    playhead_us: i64,
    file_name: String,
) -> Result<Option<String>, VediaError> {
    use tauri_plugin_dialog::DialogExt;
    // The dialog plugin dispatches the native panel to the main thread.
    // Only its result and local image processing block this worker.
    tauri::async_runtime::spawn_blocking(move || {
        let frame = plan(&project, playhead_us)?;
        let Some(path) = app
            .dialog()
            .file()
            .set_title("导出当前帧 PNG · 不含字幕和批注")
            .add_filter("PNG 图片", &["png"])
            .set_file_name(suggested(&file_name))
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let mut path = path
            .into_path()
            .map_err(|_| failed("请选择本地 PNG 文件。"))?;
        if path.extension().is_none() {
            path.set_extension("png");
        }
        frame.save(&project, &path)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| failed("导出当前帧时发生错误，请重试。"))?
}

#[cfg(test)]
mod tests;
