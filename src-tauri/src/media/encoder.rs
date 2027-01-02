//! Pick only encoders actually advertised by this copy of FFmpeg. The
//! bundled macOS tools have VideoToolbox and ship without GPL libraries.
use crate::error::VediaError;
use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum H264Encoder {
    VideoToolbox,
    SystemSoftware,
    MediaFoundation,
    X264,
}

impl H264Encoder {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::VideoToolbox | Self::SystemSoftware => "h264_videotoolbox",
            Self::MediaFoundation => "h264_mf",
            Self::X264 => "libx264",
        }
    }

    pub(crate) fn acceleration(self) -> &'static [&'static str] {
        match self {
            Self::VideoToolbox => &["-allow_sw", "1"],
            Self::SystemSoftware => &["-require_sw", "1"],
            Self::MediaFoundation | Self::X264 => &[],
        }
    }

    pub(crate) fn hardware(self) -> bool {
        matches!(self, Self::VideoToolbox | Self::MediaFoundation)
    }
}

pub(super) fn available(ffmpeg: &Path) -> Vec<H264Encoder> {
    match Command::new(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .output()
    {
        Ok(list) if list.status.success() => candidates(&String::from_utf8_lossy(&list.stdout)),
        _ => vec![],
    }
}

fn candidates(list: &str) -> Vec<H264Encoder> {
    let has = |codec| {
        list.lines().any(|line| {
            let mut fields = line.split_ascii_whitespace();
            fields.next().is_some_and(|f| f.starts_with('V')) && fields.next() == Some(codec)
        })
    };
    let mut encoders = Vec::new();
    if has("h264_videotoolbox") {
        encoders.extend([H264Encoder::VideoToolbox, H264Encoder::SystemSoftware]);
    }
    // Packaged Windows builds ship an LGPL FFmpeg without libx264.
    if has("h264_mf") {
        encoders.push(H264Encoder::MediaFoundation);
    }
    if has("libx264") {
        encoders.push(H264Encoder::X264);
    }
    encoders
}

const FAILED: &str = "encoder_unavailable";

pub(super) fn unavailable() -> VediaError {
    VediaError::new(
        FAILED,
        "暂时无法编码 H.264 视频。请关闭其他视频导出任务后重试，或检查桌面版安装。",
    )
}

pub(super) fn encoder_error(message: &str) -> bool {
    // Match codec diagnostics, never a path or a generic mux/decode error.
    message.lines().any(|line| {
        let line = line.trim_start();
        if line.starts_with("Unrecognized option 'require_sw'")
            || line.starts_with("Unrecognized option 'allow_sw'")
        {
            return true;
        }
        ["h264_videotoolbox", "h264_mf", "libx264"].into_iter().any(|codec| {
            line.starts_with(&format!("[{codec} @"))
                || line.contains(&format!("Unknown encoder '{codec}'"))
                || line.split_once("] ").is_some_and(|(context, error)| {
                    context.starts_with("[vost#")
                        && context.contains(&format!("/{codec} @"))
                        && (error.contains("opening encoder") || error.contains("encoding a frame"))
                })
        })
    })
}

// Test the actual source and settings so a GPU session that becomes unavailable
// between discovery and the first frame can still fall back to software.
pub(crate) fn with_encoder(
    ffmpeg: &Path,
    stage: &Path,
    mut attempt: impl FnMut(H264Encoder) -> Result<(), VediaError>,
) -> Result<H264Encoder, VediaError> {
    try_candidates(&available(ffmpeg), |encoder| {
        let result = attempt(encoder);
        if result.is_err() {
            let _ = fs::remove_file(stage);
        }
        result
    })
}

fn try_candidates(
    encoders: &[H264Encoder],
    mut attempt: impl FnMut(H264Encoder) -> Result<(), VediaError>,
) -> Result<H264Encoder, VediaError> {
    if encoders.is_empty() {
        return Err(VediaError::new(
            "encoder_missing",
            "找不到可用的 H.264 编码器，请检查桌面版安装。",
        ));
    }
    for &encoder in encoders {
        match attempt(encoder) {
            Ok(()) => return Ok(encoder),
            Err(error) if error.code == FAILED => continue,
            Err(error) => return Err(error),
        }
    }
    Err(unavailable())
}

#[cfg(test)]
mod tests {
    use super::{H264Encoder::*, *};

    const MAC: &str = " V....D h264_videotoolbox  VideoToolbox H.264 encoder";
    const BOTH: &str = " V....D libx264 H.264\n V....D h264_videotoolbox  VideoToolbox H.264";
    const WINDOWS: &str = " V....D h264_mf  MediaFoundation H.264";

    #[test]
    fn no_phantom_x264_in_a_bundled_or_incomplete_toolchain() {
        assert_eq!(candidates(MAC), [VideoToolbox, SystemSoftware]);
        assert_eq!(candidates(BOTH), [VideoToolbox, SystemSoftware, X264]);
        assert_eq!(candidates(WINDOWS), [MediaFoundation]);
        assert!(MediaFoundation.hardware());
        assert_eq!(MediaFoundation.name(), "h264_mf");
        let unavailable = candidates(" V....D libx264rgb  libx264 RGB");
        assert_eq!(
            try_candidates(&unavailable, |_| panic!()).unwrap_err().code,
            "encoder_missing"
        );
    }

    #[test]
    fn retry_failed_sessions_in_software_only_when_available() {
        let mut tried = vec![];
        let selected = try_candidates(&candidates(MAC), |encoder| {
            tried.push(encoder);
            if encoder == VideoToolbox {
                Err(unavailable())
            } else {
                Ok(())
            }
        })
        .unwrap();
        assert_eq!(tried, [VideoToolbox, SystemSoftware]);
        assert_eq!(selected, SystemSoftware);
        assert_eq!(selected.acceleration(), ["-require_sw", "1"]);
        let x264_only = |encoder| {
            if encoder == X264 {
                Ok(())
            } else {
                Err(unavailable())
            }
        };
        assert_eq!(try_candidates(&candidates(BOTH), x264_only).unwrap(), X264);
        assert_eq!(
            try_candidates(&candidates(MAC), x264_only)
                .unwrap_err()
                .code,
            FAILED
        );
    }

    #[test]
    fn cancelled_or_invalid_renders_do_not_restart() {
        for code in ["cancelled", "no_space", "export_failed", "incomplete_video"] {
            let mut calls = 0;
            let result = try_candidates(&candidates(BOTH), |_| {
                calls += 1;
                Err(VediaError::new(code, ""))
            });
            assert_eq!(result.unwrap_err().code, code);
            assert_eq!(calls, 1);
        }
        assert!(encoder_error(
            "[h264_videotoolbox @ 0x123] Error: cannot create compression session"
        ));
        assert!(encoder_error(
            "[vost#0:0/h264_videotoolbox @ 0x123] Error while opening encoder"
        ));
        assert!(!encoder_error(
            "[vost#0:0/h264_videotoolbox @ 0x123] Error submitting a packet to the muxer"
        ));
        assert!(!encoder_error(
            "Error opening /Films/h264_videotoolbox/我的视频.mov"
        ));
    }
}
