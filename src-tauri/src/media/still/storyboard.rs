//! The sheet is assembled from local originals in the blocking worker.
//! Labels may be painted by the webview, so saving is a separate operation
//! that accepts only a suggested basename and one fully decodable still.
use super::{
    plan_frame,
    raster::{self, Raster},
    shot_at,
};
use crate::{
    error::VediaError,
    jobs::single::{Error as JobError, Slot, Task},
    model::Project,
    project_io::validate_project,
};
use std::{
    io::Cursor,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

const EDGE: u32 = 4096;
const MIB: usize = 1024 * 1024;
const MAX_PNG: usize = 72 * MIB;
const MAX_NAME: usize = 512;

fn failed(message: &str) -> VediaError {
    VediaError::new("storyboard", message)
}

fn job_error(error: JobError) -> VediaError {
    match error {
        JobError::Busy | JobError::Unavailable => {
            VediaError::new("storyboard_busy", "正在处理另一张分镜图，请稍后再试。")
        }
        JobError::Cancelled => VediaError::new("cancelled", "已取消生成分镜图。"),
    }
}

#[derive(Default)]
pub(crate) struct StoryboardJobs(Slot);

impl StoryboardJobs {
    fn begin(&self, id: String) -> Result<Task, VediaError> {
        check_id(&id)?;
        self.0.begin(id).map_err(job_error)
    }

    fn cancel(&self, id: &str) -> Result<(), VediaError> {
        check_id(id)?;
        self.0.cancel(id).map_err(job_error)
    }

    // Reserve the same memory budget while saving. A webview cannot target
    // this slot with a render cancellation, even while the panel is open.
    fn saving(&self) -> Result<Task, VediaError> {
        self.0.begin(String::new()).map_err(job_error)
    }
}

fn check_id(id: &str) -> Result<(), VediaError> {
    if id.trim().is_empty() || id.len() > 128 || id.chars().any(char::is_control) {
        return Err(failed("分镜图任务编号无效，请重新生成。"));
    }
    Ok(())
}

fn check(cancel: &AtomicBool) -> Result<(), VediaError> {
    if cancel.load(Ordering::Acquire) {
        return Err(job_error(JobError::Cancelled));
    }
    Ok(())
}

fn at(location: &str, error: VediaError) -> VediaError {
    VediaError::new(error.code, format!("{location} · {}", error.message))
}

// Fallible allocation for a potentially large canvas. Keep cancellation
// responsive even while initializing a full-resolution black matte.
fn buffer(size: usize, cancel: &AtomicBool) -> Result<Vec<u8>, VediaError> {
    const BLACK: &[u8] = &[0; 32 * 1024];
    let mut pixels = Vec::new();
    pixels
        .try_reserve_exact(size)
        .map_err(|_| failed("没有足够的内存，请缩小分镜图。"))?;
    while pixels.len() < size {
        check(cancel)?;
        let length = BLACK.len().min(size - pixels.len());
        pixels.extend_from_slice(&BLACK[..length]);
    }
    Ok(pixels)
}

fn size(count: usize, columns: u32, w: u32, h: u32) -> Result<(u32, u32), VediaError> {
    if !(1..=16).contains(&count) {
        return Err(failed("每张分镜图请选择 1 至 16 个画面。"));
    }
    if !(1..=4.min(count as u32)).contains(&columns) {
        return Err(failed("请选择 1 至 4 列，列数不能超过画面数。"));
    }
    if !(1..=EDGE).contains(&w) || !(1..=EDGE).contains(&h) {
        return Err(failed("每格的宽高须在 1 至 4096 像素之间。"));
    }
    let width = w * columns;
    let height = h * (count as u32).div_ceil(columns);
    if width.max(height) > EDGE {
        return Err(failed("分镜图宽高最多 4096 像素，请调整列数或单格尺寸。"));
    }
    Ok((width, height))
}

fn render(
    project: &Project,
    positions: &[i64],
    columns: u32,
    cell_width: u32,
    cell_height: u32,
    cancel: &AtomicBool,
) -> Result<Vec<u8>, VediaError> {
    check(cancel)?;
    let (width, height) = size(positions.len(), columns, cell_width, cell_height)?;
    validate_project(project)?;
    // Validate all positions and stamp all sources before starting any
    // decoder. A late offline shot should not waste the earlier work.
    let mut frames = Vec::with_capacity(positions.len());
    for (index, &position) in positions.iter().enumerate() {
        check(cancel)?;
        let cell = format!("第 {} 格", index + 1);
        let shot = shot_at(project, position).map_err(|e| at(&cell, e))?;
        let location = format!(
            "{cell} · 第 {} 场第 {} 镜",
            shot.scene_number, shot.shot_number
        );
        let mut frame =
            plan_frame(&project.settings, position, shot).map_err(|e| at(&location, e))?;
        frame.width = cell_width;
        frame.height = cell_height;
        frames.push((location, frame));
    }

    let stride = width as usize * 3;
    let line = cell_width as usize * 3;
    let mut pixels = if frames.len() > 1 {
        buffer(stride * height as usize, cancel)?
    } else {
        Vec::new()
    };
    for (index, (location, frame)) in frames.iter().enumerate() {
        check(cancel)?;
        let picture = frame.rgb(cancel);
        check(cancel)?;
        let picture = picture.map_err(|e| at(location, e))?;
        if frames.len() == 1 {
            pixels = picture;
            break;
        }
        let left = index % columns as usize * line;
        let top = index / columns as usize * cell_height as usize;
        for (y, row) in picture.chunks_exact(line).enumerate() {
            let start = (top + y) * stride + left;
            pixels[start..start + line].copy_from_slice(row);
        }
    }
    let mut png = Vec::new();
    let result = Raster::rgb(width, height, pixels).encode(&mut png, cancel);
    check(cancel)?;
    result.map_err(|_| failed("无法编码分镜图，请缩小尺寸后重试。"))?;
    for (location, frame) in &frames {
        check(cancel)?;
        frame.unchanged().map_err(|e| at(location, e))?;
    }
    check(cancel)?;
    Ok(png)
}

fn invalid_png() -> VediaError {
    VediaError::new("storyboard_png", "请重新生成完整的静态 PNG 分镜图。")
}

// The PNG decoder intentionally ignores some malformed animation controls
// (e.g. zero-frame acTL). Require one still and one exact end marker, and
// bound the number of chunks before the decoder processes any metadata.
fn static_chunks(bytes: &[u8]) -> bool {
    let Some(mut chunks) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n") else {
        return false;
    };
    for _ in 0..131_072 {
        let Some((size, rest)) = chunks.split_first_chunk::<4>() else {
            return false;
        };
        let Some((kind, data)) = rest.split_first_chunk::<4>() else {
            return false;
        };
        let length = u32::from_be_bytes(*size) as usize;
        match kind {
            b"acTL" | b"fcTL" | b"fdAT" => return false,
            b"IEND" => return length == 0 && data.len() == 4,
            _ => (),
        }
        let Some(next) = data.get(length..).and_then(|tail| tail.get(4..)) else {
            return false;
        };
        chunks = next;
    }
    false
}

// Decoder limits cover internal buffers. Bound the caller-owned decoded
// image separately, keeping even the largest RGBA8 canvas within 64 MiB.
fn decode(bytes: &[u8]) -> Result<Raster, VediaError> {
    if bytes.len() > MAX_PNG {
        return Err(failed("分镜图文件超过 72 MiB，请缩小尺寸。"));
    }
    if !static_chunks(bytes) {
        return Err(invalid_png());
    }
    let mut options = png::DecodeOptions::default();
    options.set_ignore_checksums(false);
    options.set_skip_ancillary_crc_failures(false);
    options.set_ignore_text_chunk(true);
    options.set_ignore_iccp_chunk(true);
    let mut decoder = png::Decoder::new_with_options(Cursor::new(bytes), options);
    decoder.set_limits(png::Limits { bytes: 8 * MIB });
    // Fold palettes and transparency keys into ordinary pixel channels.
    decoder.set_transformations(png::Transformations::EXPAND);
    let header = decoder.read_header_info().map_err(|_| invalid_png())?;
    let (width, height) = (header.width, header.height);
    if !(1..=EDGE).contains(&width) || !(1..=EDGE).contains(&height) {
        return Err(failed("请将分镜图宽高控制在 1 至 4096 像素之间。"));
    }
    let mut reader = decoder.read_info().map_err(|_| invalid_png())?;
    let size = reader
        .output_buffer_size()
        .filter(|&n| n <= width as usize * height as usize * 8)
        .ok_or_else(invalid_png)?;
    let mut pixels = buffer(size, &AtomicBool::new(false))?;
    let image = reader.next_frame(&mut pixels).map_err(|_| invalid_png())?;
    reader.finish().map_err(|_| invalid_png())?;
    if (image.width, image.height) != (width, height) || image.buffer_size() != size {
        return Err(invalid_png());
    }
    Ok(Raster {
        width,
        height,
        color: image.color_type,
        depth: image.bit_depth,
        pixels,
    })
}

fn packet(bytes: &[u8]) -> Result<(&str, Raster), VediaError> {
    let Some((&[high, low], body)) = bytes.split_first_chunk::<2>() else {
        return Err(invalid_png());
    };
    let len = u16::from_be_bytes([high, low]) as usize;
    if len == 0 || len > MAX_NAME || len >= body.len() {
        return Err(invalid_png());
    }
    let (name, png) = body.split_at(len);
    let name = std::str::from_utf8(name)
        .ok()
        .filter(|s| raster::plain_name(s))
        .ok_or_else(|| failed("请使用不含路径的 PNG 文件名。"))?;
    Ok((raster::suggested(name, "分镜图.png"), decode(png)?))
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub(crate) async fn render_storyboard(
    project: Project,
    positions_us: Vec<i64>,
    columns: u32,
    cell_width: u32,
    cell_height: u32,
    job_id: String,
    jobs: tauri::State<'_, StoryboardJobs>,
) -> Result<tauri::ipc::Response, VediaError> {
    let task = jobs.begin(job_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        render(
            &project,
            &positions_us,
            columns,
            cell_width,
            cell_height,
            &task.cancel,
        )
        .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| failed("无法生成分镜图，请重新尝试。"))?
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub(crate) fn cancel_storyboard(
    job_id: String,
    jobs: tauri::State<'_, StoryboardJobs>,
) -> Result<(), VediaError> {
    jobs.cancel(&job_id)
}

fn save_selected(path: Option<PathBuf>, image: Raster) -> Result<Option<String>, VediaError> {
    let Some(path) = path else {
        return Ok(None);
    };
    raster::save_new(&path, || Ok(image), || Ok(()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub(crate) async fn save_storyboard(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
    jobs: tauri::State<'_, StoryboardJobs>,
) -> Result<Option<String>, VediaError> {
    let task = jobs.saving()?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid_png());
    };
    // Borrow the IPC payload during validation, without cloning the PNG.
    // Only the suggested basename and decoded pixels cross to the worker.
    let (name, image) = packet(bytes)?;
    let name = name.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let _task = task;
        let path = raster::destination(&app, "导出分镜图 PNG", &name)?;
        save_selected(path, image)
    })
    .await
    .map_err(|_| failed("无法保存分镜图，请重试。"))?
}

#[cfg(test)]
mod tests;
