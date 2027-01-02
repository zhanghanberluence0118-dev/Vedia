//! Canvas PNGs become original media, never disposable cache entries. The
//! webview can submit a single ordered batch, but cannot choose a destination
//! or name, open an arbitrary directory, replace a batch, or delete files.
use crate::{
    archive::available_bytes,
    error::VediaError,
    model::{Asset, AssetKind},
    relink::link,
    timeutil::new_id,
};
use std::{
    fs,
    io::{self, Cursor, Write},
    path::{Path, PathBuf},
};

const MIB: u64 = 1024 * 1024;
const MAX_BYTES: u64 = 200 * MIB;
const RESERVE: u64 = 128 * MIB;
const MAX_FRAMES: usize = 100;
const MAX_SIDE: u32 = 16_384;
const MAX_PIXELS: u64 = 48_000_000;

struct Frame<'a> {
    png: &'a [u8],
    width: u32,
    height: u32,
}

fn invalid(index: usize) -> VediaError {
    VediaError::new(
        "invalid_board_frame",
        format!("第 {index} 格不是完整的静态 PNG 图片，请重新提取分镜。"),
    )
}

// Read one complete PNG at a time from the borrowed IPC buffer. A matched
// IEND marker inside compressed pixels or metadata is not a frame boundary.
// Decode every scanline to reject damaged data without expanding all images
// into RAM. Never re-encode the original canvas bytes.
fn frames(mut bytes: &[u8]) -> Result<Vec<Frame<'_>>, VediaError> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_BYTES {
        return Err(VediaError::new(
            "board_size",
            "分镜画面为空或超过 200 MB，请缩小原图后重试。",
        ));
    }
    let mut frames: Vec<Frame<'_>> = Vec::new();
    let mut pixels = 0;
    while !bytes.is_empty() {
        let index = frames.len() + 1;
        if index > MAX_FRAMES {
            return Err(VediaError::new("board_count", "一次最多提取 100 格分镜。"));
        }
        let mut cursor = Cursor::new(bytes);
        let mut options = png::DecodeOptions::default();
        options.set_ignore_checksums(false);
        options.set_skip_ancillary_crc_failures(false);
        options.set_ignore_text_chunk(true);
        options.set_ignore_iccp_chunk(true);
        let mut decoder = png::Decoder::new_with_options(&mut cursor, options);
        decoder.set_limits(png::Limits {
            bytes: 8 * MIB as usize,
        });
        let header = decoder.read_header_info().map_err(|_| invalid(index))?;
        let (width, height) = (header.width, header.height);
        if width.max(height) > MAX_SIDE {
            return Err(VediaError::new(
                "board_dimensions",
                format!("第 {index} 格过大，单边最多 16384 像素。"),
            ));
        }
        pixels += u64::from(width) * u64::from(height);
        if pixels > MAX_PIXELS {
            return Err(VediaError::new(
                "board_dimensions",
                "分镜总分辨率超过 4800 万像素，请缩小原图后重试。",
            ));
        }
        if frames
            .first()
            .is_some_and(|f| (f.width, f.height) != (width, height))
        {
            return Err(VediaError::new(
                "board_dimensions",
                format!("第 {index} 格与第一格的尺寸不一致，请重新提取分镜。"),
            ));
        }
        let mut reader = decoder.read_info().map_err(|_| invalid(index))?;
        if reader.info().animation_control.is_some() || reader.info().frame_control.is_some() {
            return Err(invalid(index));
        }
        while reader.next_row().map_err(|_| invalid(index))?.is_some() {}
        reader.finish().map_err(|_| invalid(index))?;
        let (png, rest) = bytes.split_at(cursor.position() as usize);
        if !png.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82") {
            return Err(invalid(index));
        }
        frames.push(Frame { png, width, height });
        bytes = rest;
    }
    Ok(frames)
}

fn location() -> VediaError {
    VediaError::new(
        "board_directory",
        "无法使用分镜素材文件夹。请检查应用数据目录的写入权限，确保它没有被替换为链接。",
    )
}

fn directory(data_dir: &Path) -> Result<PathBuf, VediaError> {
    if !data_dir.is_absolute() {
        return Err(location());
    }
    let root = data_dir.join("BoardFrames");
    for folder in [data_dir, root.as_path()] {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .recursive(true)
            .create(folder)
            .map_err(|_| location())?;
        let meta = fs::symlink_metadata(folder).map_err(|_| location())?;
        if link(&meta) || !meta.is_dir() {
            return Err(location());
        }
    }
    Ok(root)
}

fn check_space(free: Option<u64>, bytes: u64) -> Result<(), VediaError> {
    let free = free.ok_or_else(location)?;
    if free < bytes + RESERVE {
        return Err(VediaError::new(
            "board_space",
            format!(
                "本机空间不足。保存这批分镜需至少 {} MB 可用空间，含 128 MB 预留空间。",
                (bytes + RESERVE).div_ceil(MIB)
            ),
        ));
    }
    Ok(())
}

fn save_error(_: io::Error) -> VediaError {
    VediaError::new(
        "board_write",
        "未能完整保存分镜，请检查本机空间和文件夹权限后重试。",
    )
}

fn write_frame(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::File::create_new(path)?;
    file.write_all(bytes)?;
    file.sync_data()
}

fn incomplete() -> VediaError {
    VediaError::new(
        "board_incomplete",
        "分镜传输不完整，未保存任何画面。请重新提取分镜。",
    )
}

// Check both lengths when supplied. A stream truncated exactly between
// two complete PNGs would otherwise look like a valid shorter batch.
fn store(
    data_dir: &Path,
    bytes: &[u8],
    declared: Option<(usize, usize)>,
    mut write: impl FnMut(&Path, &[u8]) -> io::Result<()>,
) -> Result<Vec<Asset>, VediaError> {
    if declared
        .is_some_and(|(count, size)| !(1..=MAX_FRAMES).contains(&count) || size != bytes.len())
    {
        return Err(incomplete());
    }
    let frames = frames(bytes)?;
    if declared.is_some_and(|(count, _)| count != frames.len()) {
        return Err(incomplete());
    }
    let root = directory(data_dir)?;
    check_space(available_bytes(&root), bytes.len() as u64)?;
    let batch = new_id();
    let final_dir = root.join(&batch);
    let stage = root.join(format!(".partial-{}", new_id()));
    fs::create_dir(&stage).map_err(save_error)?;
    let result = (|| {
        let mut assets = Vec::with_capacity(frames.len());
        for (i, frame) in frames.iter().enumerate() {
            let name = format!("{}-分镜-{:02}.png", &batch[..8], i + 1);
            write(&stage.join(&name), frame.png).map_err(save_error)?;
            let source = final_dir
                .join(&name)
                .into_os_string()
                .into_string()
                .map_err(|_| location())?;
            assets.push(Asset {
                id: new_id(),
                file_name: name,
                source_path: source.clone(),
                kind: AssetKind::Image,
                duration_us: 3_000_000,
                width: Some(frame.width),
                height: Some(frame.height),
                has_audio: false,
                thumbnail_path: Some(source),
                origin: None,
            });
        }
        if !matches!(fs::symlink_metadata(&final_dir), Err(e) if e.kind() == io::ErrorKind::NotFound)
        {
            return Err(location());
        }
        fs::rename(&stage, final_dir).map_err(save_error)?;
        Ok(assets)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}

#[cfg(feature = "desktop")]
fn data_path(app: &tauri::AppHandle) -> Result<PathBuf, VediaError> {
    use tauri::Manager;
    app.path().app_local_data_dir().map_err(|_| location())
}

// Run off the UI thread, borrowing the raw message for the whole import.
// JSON arrays (and a second owned copy of a 200 MiB batch) are unnecessary.
#[cfg(feature = "desktop")]
#[tauri::command(async)]
pub fn persist_board_frames(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<Asset>, VediaError> {
    use std::sync::{Mutex, TryLockError};
    static IMPORT: Mutex<()> = Mutex::new(());
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid(1));
    };
    let _lock = match IMPORT.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::Poisoned(e)) => e.into_inner(),
        Err(TryLockError::WouldBlock) => {
            return Err(VediaError::new(
                "board_busy",
                "正在保存另一批分镜，请稍后再试。",
            ))
        }
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .map(|field| {
                field
                    .to_str()
                    .ok()
                    .and_then(|text| text.parse::<usize>().ok())
                    .ok_or_else(incomplete)
            })
            .transpose()
    };
    let declared = match (header("x-vedia-frames")?, header("x-vedia-bytes")?) {
        (None, None) => None,
        (Some(count), Some(size)) => Some((count, size)),
        _ => return Err(incomplete()),
    };
    store(&data_path(&app)?, bytes, declared, write_frame)
}

#[cfg(feature = "desktop")]
#[tauri::command(async)]
pub fn board_frames_directory(app: tauri::AppHandle, reveal: bool) -> Result<String, VediaError> {
    let folder = directory(&data_path(&app)?)?;
    let path = folder
        .into_os_string()
        .into_string()
        .map_err(|_| location())?;
    if reveal {
        #[cfg(target_os = "macos")]
        let opened = std::process::Command::new("/usr/bin/open")
            .arg(&path)
            .status()
            .is_ok_and(|s| s.success());
        #[cfg(not(target_os = "macos"))]
        let opened = false;
        if !opened {
            return Err(VediaError::new(
                "board_reveal",
                format!("请手动打开分镜素材文件夹 {path}"),
            ));
        }
    }
    Ok(path)
}

#[cfg(test)]
mod tests;
