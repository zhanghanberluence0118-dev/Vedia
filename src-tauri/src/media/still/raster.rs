//! The only file output for single frames and storyboard sheets. No caller
//! can pass encoded bytes to the publisher. The PNG writer starts from pixels.
use crate::{
    error::VediaError,
    media::{publish_new, source_stamp},
    timeutil::new_id,
};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

pub(super) struct Raster {
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) color: png::ColorType,
    pub(super) depth: png::BitDepth,
    pub(super) pixels: Vec<u8>,
}

impl Raster {
    pub(super) fn rgb(width: u32, height: u32, pixels: Vec<u8>) -> Self {
        Self {
            width,
            height,
            color: png::ColorType::Rgb,
            depth: png::BitDepth::Eight,
            pixels,
        }
    }

    // Stream deflate output instead of allocating a second compressed image
    // inside the encoder. Check cancellation even during a large noisy sheet.
    pub(super) fn encode(
        &self,
        out: impl Write,
        cancel: &AtomicBool,
    ) -> Result<(), png::EncodingError> {
        let mut png = png::Encoder::new(out, self.width, self.height);
        png.set_color(self.color);
        png.set_depth(self.depth);
        // Fast's default streaming compressor can expand noisy pixels by
        // over a third. A low deflate level keeps even 4096² RGBA bounded.
        png.set_filter(png::Filter::Adaptive);
        png.set_deflate_compression(png::DeflateCompression::Level(1));
        let mut writer = png.write_header()?;
        let mut stream = writer.stream_writer_with_size(64 * 1024)?;
        for chunk in self.pixels.chunks(128 * 1024) {
            if cancel.load(Ordering::Acquire) {
                return Err(io::Error::from(io::ErrorKind::Interrupted).into());
            }
            stream.write_all(chunk)?;
        }
        stream.finish()?;
        writer.finish()
    }
}

fn failed(message: &str) -> VediaError {
    VediaError::new("png_save", message)
}

pub(super) fn save_new(
    target: &Path,
    prepare: impl FnOnce() -> Result<Raster, VediaError>,
    verify: impl FnOnce() -> Result<(), VediaError>,
) -> Result<(), VediaError> {
    if !target.is_absolute()
        || !target
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
    {
        return Err(failed("请选择本地目录并使用 .png 文件名。"));
    }
    match fs::symlink_metadata(target) {
        Ok(_) => return Err(failed("同名文件已存在，请换一个名称保存。")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(VediaError::io("检查保存位置", e)),
    }
    let image = prepare()?;
    let stage = target.with_file_name(format!(".vedia-png-{}.part", new_id()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let out = options
        .open(&stage)
        .map_err(|e| VediaError::io("创建 PNG", e))?;
    let owns_stage = || {
        let Ok(stamp) = out.metadata().and_then(|m| source_stamp(&stage, &m)) else {
            return false;
        };
        fs::symlink_metadata(&stage)
            .is_ok_and(|m| m.is_file() && source_stamp(&stage, &m).ok() == Some(stamp))
    };
    let result = (|| {
        image
            .encode(&out, &AtomicBool::new(false))
            .map_err(|_| failed("无法写入 PNG，请检查磁盘空间。"))?;
        out.sync_all().map_err(|e| VediaError::io("写入 PNG", e))?;
        verify()?;
        if !owns_stage() {
            return Err(failed("临时图片已被更改，请换一个文件夹重试。"));
        }
        publish_new(&stage, target).map_err(|e| VediaError::io("保存 PNG", e))
    })();
    if result.is_err() && owns_stage() {
        let _ = fs::remove_file(stage);
    }
    result
}

pub(super) fn plain_name(name: &str) -> bool {
    name.trim() == name
        && !name.starts_with('.')
        && Path::new(name)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

pub(super) fn suggested<'a>(name: &'a str, fallback: &'a str) -> &'a str {
    if name.len() <= 240 && plain_name(name) {
        name
    } else {
        fallback
    }
}

#[cfg(feature = "desktop")]
pub(super) fn destination(
    app: &tauri::AppHandle,
    title: &str,
    name: &str,
) -> Result<Option<std::path::PathBuf>, VediaError> {
    use tauri_plugin_dialog::DialogExt;
    let Some(path) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("PNG 图片", &["png"])
        .set_file_name(name)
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
    Ok(Some(path))
}
