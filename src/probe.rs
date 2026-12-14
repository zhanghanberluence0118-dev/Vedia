use crate::error::VediaError;
use crate::model::ProbeSummary;
use crate::timeutil::parse_seconds_to_us;
use crate::tools::run_command;
use serde_json::Value;
use std::path::Path;

pub fn ffprobe_args(path: &Path) -> Vec<String> {
    vec![
        "-v".into(),
        "error".into(),
        "-hide_banner".into(),
        "-print_format".into(),
        "json".into(),
        "-show_format".into(),
        "-show_streams".into(),
        "-show_error".into(),
        "-i".into(),
        path_arg(path),
    ]
}

pub fn probe_file(path: &Path) -> Result<ProbeSummary, VediaError> {
    let args = ffprobe_args(path);
    let output = run_command("ffprobe", &args)?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        let reason = error_from_probe(&stdout).unwrap_or_else(|| {
            let text = stderr.trim();
            if text.is_empty() {
                "ffprobe 无法识别这个文件".to_string()
            } else {
                text.chars().take(400).collect()
            }
        });
        return Err(VediaError::new(
            "probe_failed",
            format!("无法读取媒体信息：{reason}"),
        ));
    }
    let value: Value = serde_json::from_str(&stdout)
        .map_err(|err| VediaError::new("probe_failed", format!("ffprobe 没有返回 JSON：{err}")))?;
    if value
        .get("streams")
        .and_then(|v| v.as_array())
        .map(|s| s.is_empty())
        .unwrap_or(true)
        && value.get("format").is_none()
    {
        return Err(VediaError::new("probe_failed", "文件里没有可用的音视频流"));
    }
    parse_probe(&value).ok_or_else(|| VediaError::new("probe_failed", "文件里没有可用的音视频流"))
}

fn error_from_probe(stdout: &str) -> Option<String> {
    let value: Value = serde_json::from_str(stdout).ok()?;
    value
        .get("error")
        .and_then(|e| e.get("string"))
        .and_then(|s| s.as_str())
        .map(|s| s.to_string())
}

fn parse_probe(value: &Value) -> Option<ProbeSummary> {
    let streams = value.get("streams")?.as_array()?;
    let mut video: Option<Value> = None;
    let mut audio: Option<Value> = None;
    for stream in streams {
        let attached = stream
            .pointer("/disposition/attached_pic")
            .and_then(|v| v.as_i64())
            == Some(1);
        match stream.get("codec_type").and_then(|v| v.as_str()) {
            Some("video") if !attached && video.is_none() => video = Some(stream.clone()),
            Some("audio") if audio.is_none() => audio = Some(stream.clone()),
            _ => {}
        }
    }
    if video.is_none() && audio.is_none() {
        return None;
    }
    let format = value.get("format");
    let duration_text = format
        .and_then(|f| f.get("duration"))
        .and_then(|v| v.as_str())
        .or_else(|| {
            video
                .as_ref()
                .and_then(|s| s.get("duration"))
                .and_then(|v| v.as_str())
        })
        .or_else(|| {
            audio
                .as_ref()
                .and_then(|s| s.get("duration"))
                .and_then(|v| v.as_str())
        });
    let duration_us = duration_text.and_then(|t| parse_seconds_to_us(t).ok());
    let (width, height, rotation, video_codec, frame_rate, avg, r_rate, vfr) =
        if let Some(video) = &video {
            let width = json_u32(video.get("width"));
            let height = json_u32(video.get("height"));
            let rotation = rotation_degrees(video);
            let avg = video
                .get("avg_frame_rate")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let r = video
                .get("r_frame_rate")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let vfr = match (
                avg.as_deref().and_then(crate::timeutil::parse_ratio),
                r.as_deref().and_then(crate::timeutil::parse_ratio),
            ) {
                (Some(a), Some(b)) => a != b,
                _ => false,
            };
            let frame_rate = avg
                .as_deref()
                .filter(|s| crate::timeutil::parse_ratio(s).is_some())
                .or(r
                    .as_deref()
                    .filter(|s| crate::timeutil::parse_ratio(s).is_some()))
                .map(str::to_string);
            (
                width,
                height,
                rotation,
                video
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                frame_rate,
                avg,
                r,
                vfr,
            )
        } else {
            (None, None, 0, None, None, None, None, false)
        };
    let (display_width, display_height) = match (width, height) {
        (Some(w), Some(h)) if rotation.abs() % 180 == 90 => (Some(h), Some(w)),
        (w, h) => (w, h),
    };
    Some(ProbeSummary {
        container: format
            .and_then(|f| f.get("format_name"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        duration_us,
        has_video: video.is_some(),
        has_audio: audio.is_some(),
        width,
        height,
        display_width,
        display_height,
        frame_rate,
        avg_frame_rate: avg,
        r_frame_rate: r_rate,
        is_variable_frame_rate: vfr,
        rotation_degrees: rotation,
        video_codec,
        audio_codec: audio
            .as_ref()
            .and_then(|s| s.get("codec_name"))
            .and_then(|v| v.as_str())
            .map(str::to_string),
        sample_rate: audio.as_ref().and_then(|s| {
            s.get("sample_rate")
                .and_then(|v| v.as_str())
                .and_then(|t| t.parse().ok())
        }),
        channels: audio.as_ref().and_then(|s| {
            json_u32(s.get("channels")).map(|n| n as u16).or_else(|| {
                s.get("channels")
                    .and_then(|v| v.as_str())
                    .and_then(|t| t.parse().ok())
            })
        }),
    })
}

fn rotation_degrees(stream: &Value) -> i32 {
    let list = stream.get("side_data_list").and_then(|v| v.as_array());
    if let Some(list) = list {
        for item in list {
            if let Some(value) = item.get("rotation") {
                if let Some(n) = json_i32(Some(value)) {
                    return n;
                }
            }
        }
    }
    0
}

fn json_u32(value: Option<&Value>) -> Option<u32> {
    let value = value?;
    value
        .as_u64()
        .map(|n| n as u32)
        .or_else(|| value.as_str().and_then(|s| s.parse().ok()))
}

fn json_i32(value: Option<&Value>) -> Option<i32> {
    let value = value?;
    if let Some(n) = value.as_i64() {
        return Some(n as i32);
    }
    if let Some(n) = value.as_f64() {
        return Some(n.round() as i32);
    }
    value
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .map(|n| n.round() as i32)
}

pub fn path_arg(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_command_keeps_a_spaced_unicode_path_as_one_argument() {
        let args = ffprobe_args(Path::new("素材 with space/A 镜头1.mp4"));
        assert!(args.iter().any(|arg| arg == "素材 with space/A 镜头1.mp4"));
        assert!(args
            .windows(2)
            .any(|pair| pair[0] == "-i" && pair[1].contains("镜头1")));
        assert!(args.iter().all(|arg| !arg.contains("sh -c")));
    }
}
