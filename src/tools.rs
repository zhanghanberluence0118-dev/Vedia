use crate::error::{missing_tool, VediaError};
use std::collections::HashSet;
use std::io::ErrorKind;
use std::process::{Command, Stdio};
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub struct Toolchain {
    pub ffmpeg_ok: bool,
    pub ffprobe_ok: bool,
    pub ffmpeg_version: String,
    pub ffprobe_version: String,
    pub configuration_has_gpl: bool,
    pub configuration_has_nonfree: bool,
    pub libx264_present: bool,
    pub encoders: HashSet<String>,
    pub filters: HashSet<String>,
    pub preview_video_encoder: Option<String>,
    pub preview_audio_encoder: Option<String>,
    pub export_video_encoder: String,
    pub export_audio_encoder: String,
    pub can_burn_subtitles: bool,
    pub messages: Vec<String>,
}

#[derive(Clone, serde::Serialize)]
pub struct ToolchainView {
    pub ffmpeg_ok: bool,
    pub ffprobe_ok: bool,
    pub ffmpeg_version: String,
    pub ffprobe_version: String,
    pub configuration_has_gpl: bool,
    pub configuration_has_nonfree: bool,
    pub libx264_present: bool,
    pub preview_video_encoder: Option<String>,
    pub preview_audio_encoder: Option<String>,
    pub export_video_encoder: String,
    pub export_audio_encoder: String,
    pub can_burn_subtitles: bool,
    pub messages: Vec<String>,
}

impl Toolchain {
    pub fn view(&self) -> ToolchainView {
        let (export_video_encoder, overridden) = video_encoder_choice();
        let mut messages = self.messages.clone();
        if overridden {
            messages.push(format!(
                "已按环境变量 VEDIA_VIDEO_ENCODER 使用 {export_video_encoder}。默认编码器是 mpeg4，不是 libx264。这只影响你本机的 FFmpeg 进程，Vedia 不会分发 FFmpeg。"
            ));
        }
        ToolchainView {
            ffmpeg_ok: self.ffmpeg_ok,
            ffprobe_ok: self.ffprobe_ok,
            ffmpeg_version: self.ffmpeg_version.clone(),
            ffprobe_version: self.ffprobe_version.clone(),
            configuration_has_gpl: self.configuration_has_gpl,
            configuration_has_nonfree: self.configuration_has_nonfree,
            libx264_present: self.libx264_present,
            preview_video_encoder: self.preview_video_encoder.clone(),
            preview_audio_encoder: self.preview_audio_encoder.clone(),
            export_video_encoder,
            export_audio_encoder: self.export_audio_encoder.clone(),
            can_burn_subtitles: self.can_burn_subtitles,
            messages,
        }
    }
}

pub fn current() -> Toolchain {
    CAPS.get_or_init(detect).clone()
}

/// Default is the built-in MPEG-4 Part 2 encoder. `libx264` is used only when
/// `VEDIA_VIDEO_ENCODER` is set explicitly.
pub fn video_encoder_choice() -> (String, bool) {
    match std::env::var("VEDIA_VIDEO_ENCODER") {
        Ok(value) if !value.trim().is_empty() => (value.trim().to_string(), true),
        _ => ("mpeg4".to_string(), false),
    }
}

pub fn ensure_export_encoder() -> Result<String, VediaError> {
    let tools = current();
    if !tools.ffmpeg_ok {
        return Err(missing_tool("ffmpeg"));
    }
    let (encoder, _) = video_encoder_choice();
    if !tools.encoders.contains(&encoder) {
        return Err(VediaError::new(
            "encoder_missing",
            format!(
                "FFmpeg 里没有视频编码器 {encoder}。Vedia 默认使用 mpeg4，以避免依赖 libx264。请安装带 mpeg4 编码器的 FFmpeg，或在确认该构建的许可证之后设置 VEDIA_VIDEO_ENCODER。"
            ),
        ));
    }
    if !tools.encoders.contains("aac") {
        return Err(VediaError::new(
            "encoder_missing",
            "FFmpeg 里没有内置 aac 音频编码器，无法导出带声音的 MP4。",
        ));
    }
    Ok(encoder)
}

fn detect() -> Toolchain {
    let ffmpeg = command_text("ffmpeg", &["-version"]);
    let ffprobe = command_text("ffprobe", &["-version"]);
    let encoders = list_names("ffmpeg", &["-hide_banner", "-encoders"], true);
    let filters = list_names("ffmpeg", &["-hide_banner", "-filters"], false);
    let ffmpeg_ok = ffmpeg.is_some();
    let ffprobe_ok = ffprobe.is_some();
    let ffmpeg_version = ffmpeg
        .as_deref()
        .and_then(|t| t.lines().next())
        .unwrap_or("")
        .to_string();
    let ffprobe_version = ffprobe
        .as_deref()
        .and_then(|t| t.lines().next())
        .unwrap_or("")
        .to_string();
    let configuration = ffmpeg.unwrap_or_default();
    let configuration_has_gpl = configuration.contains("--enable-gpl");
    let configuration_has_nonfree = configuration.contains("--enable-nonfree");
    let libx264_present = encoders.contains("libx264");
    let preview_video_encoder = if encoders.contains("libvpx-vp9") {
        Some("libvpx-vp9".to_string())
    } else if encoders.contains("libvpx") {
        Some("libvpx".to_string())
    } else {
        None
    };
    let preview_audio_encoder = if encoders.contains("libopus") {
        Some("libopus".to_string())
    } else if encoders.contains("libvorbis") {
        Some("libvorbis".to_string())
    } else {
        None
    };
    let can_burn_subtitles = filters.contains("subtitles");
    let mut messages = Vec::new();
    if !ffmpeg_ok {
        messages.push(missing_tool("ffmpeg").message);
    }
    if !ffprobe_ok {
        messages.push(missing_tool("ffprobe").message);
    }
    if ffmpeg_ok && !encoders.contains("mpeg4") {
        messages.push(
            "这个 FFmpeg 没有 mpeg4 编码器。默认导出需要它，因为 Vedia 不默认使用 libx264。"
                .to_string(),
        );
    }
    if ffmpeg_ok && preview_video_encoder.is_none() {
        messages.push(
            "没有 VP8/VP9 编码器，预览代理不会生成。拖动播放头时改为抽取单帧。导出仍使用原始文件。"
                .to_string(),
        );
    }
    Toolchain {
        ffmpeg_ok,
        ffprobe_ok,
        ffmpeg_version,
        ffprobe_version,
        configuration_has_gpl,
        configuration_has_nonfree,
        libx264_present,
        encoders,
        filters,
        preview_video_encoder,
        preview_audio_encoder,
        export_video_encoder: "mpeg4".to_string(),
        export_audio_encoder: "aac".to_string(),
        can_burn_subtitles,
        messages,
    }
}

fn command_text(bin: &str, args: &[&str]) -> Option<String> {
    let output = Command::new(bin)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() && output.stdout.is_empty() {
        return None;
    }
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    if text.is_empty() {
        text = String::from_utf8_lossy(&output.stderr).into_owned();
    }
    Some(text)
}

fn list_names(bin: &str, args: &[&str], encoder_table: bool) -> HashSet<String> {
    let Some(text) = command_text(bin, args) else {
        return HashSet::new();
    };
    let mut names = HashSet::new();
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let Some(flags) = parts.next() else { continue };
        let Some(name) = parts.next() else { continue };
        if encoder_table {
            if flags.len() == 6 && looks_like_flags(flags) {
                names.insert(name.to_string());
            }
        } else if flags
            .chars()
            .all(|c| c == '.' || c == 'T' || c == 'S' || c == 'C')
            && !name.contains("->")
        {
            names.insert(name.to_string());
        }
    }
    names
}

fn looks_like_flags(flags: &str) -> bool {
    flags
        .chars()
        .all(|c| matches!(c, 'V' | 'A' | 'S' | 'F' | 'X' | 'B' | 'D' | 'I' | '.'))
}

pub fn run_command(bin: &str, args: &[String]) -> Result<std::process::Output, VediaError> {
    match Command::new(bin).args(args).stdin(Stdio::null()).output() {
        Ok(output) => Ok(output),
        Err(err) if err.kind() == ErrorKind::NotFound => Err(missing_tool(bin)),
        Err(err) => Err(VediaError::io(bin, err)),
    }
}

/// Runs ffmpeg and reads `-progress pipe:1` from stdout. `on_progress` receives 0..1.
pub fn run_ffmpeg_progress(
    args: &[String],
    duration_us: i64,
    on_progress: &dyn Fn(f32),
) -> Result<std::process::Output, VediaError> {
    let mut child = Command::new("ffmpeg")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| {
            if err.kind() == ErrorKind::NotFound {
                missing_tool("ffmpeg")
            } else {
                VediaError::io("ffmpeg", err)
            }
        })?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let err_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut stderr) = stderr {
            use std::io::Read;
            let _ = stderr.read_to_end(&mut buf);
        }
        buf
    });
    if let Some(stdout) = stdout {
        use std::io::{BufRead, BufReader};
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { continue };
            let us = if let Some(value) = line.strip_prefix("out_time_us=") {
                value.trim().parse::<i64>().ok()
            } else if let Some(value) = line.strip_prefix("out_time=") {
                crate::timeutil::parse_timecode_to_us(value.trim())
            } else {
                None
            };
            if let Some(us) = us {
                if duration_us > 0 {
                    on_progress((us as f32 / duration_us as f32).clamp(0.0, 1.0));
                }
            }
        }
    }
    let status = child
        .wait()
        .map_err(|err| VediaError::io("ffmpeg", err))?;
    let stderr = err_handle.join().unwrap_or_default();
    Ok(std::process::Output {
        status,
        stdout: Vec::new(),
        stderr,
    })
}

static CAPS: OnceLock<Toolchain> = OnceLock::new();

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_export_encoder_is_not_libx264() {
        let previous = std::env::var("VEDIA_VIDEO_ENCODER").ok();
        // SAFETY: this test is the only writer of the variable, and it restores the previous value.
        unsafe { std::env::remove_var("VEDIA_VIDEO_ENCODER") };
        let (name, overridden) = video_encoder_choice();
        assert_eq!(name, "mpeg4");
        assert!(!overridden);
        if let Some(previous) = previous {
            unsafe { std::env::set_var("VEDIA_VIDEO_ENCODER", previous) };
        }
    }
}
