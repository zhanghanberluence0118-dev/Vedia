//! Subtitle style, ASS burn-in, and standard SRT import.
use crate::error::VediaError;
use crate::model::{AssembledShot, Project, SubtitleStyle};
use crate::timeutil::srt_timestamp;
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SrtCue {
    pub start_us: i64,
    pub end_us: i64,
    pub text: String,
}

pub fn parse_srt(raw: &str) -> Result<Vec<SrtCue>, VediaError> {
    let text = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut cues = Vec::new();
    for block in text.split("\n\n") {
        let lines: Vec<&str> = block
            .lines()
            .map(str::trim_end)
            .filter(|line| !line.is_empty())
            .collect();
        if lines.is_empty() {
            continue;
        }
        let timing = if lines[0].contains("-->") {
            lines[0]
        } else if lines.len() > 1 && lines[1].contains("-->") {
            lines[1]
        } else {
            continue;
        };
        let Some((start, end)) = timing.split_once("-->") else {
            continue;
        };
        let start_us = parse_srt_timestamp(start.trim())?;
        let end_us = parse_srt_timestamp(end.trim().split_whitespace().next().unwrap_or(""))?;
        if end_us <= start_us {
            continue;
        }
        let body_start = if lines[0].contains("-->") { 1 } else { 2 };
        let body = lines[body_start..]
            .iter()
            .map(|line| strip_srt_tags(line))
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        if body.is_empty() {
            continue;
        }
        cues.push(SrtCue {
            start_us,
            end_us,
            text: body,
        });
    }
    if cues.is_empty() {
        return Err(VediaError::new(
            "invalid_srt",
            "没有读到有效的 SRT 字幕条目。",
        ));
    }
    Ok(cues)
}

fn parse_srt_timestamp(value: &str) -> Result<i64, VediaError> {
    let cleaned = value.replace(',', ".");
    let parts: Vec<&str> = cleaned.split(':').collect();
    if parts.len() != 3 {
        return Err(VediaError::new("invalid_srt", "字幕时间码格式无效。"));
    }
    let hours: i64 = parts[0]
        .parse()
        .map_err(|_| VediaError::new("invalid_srt", "字幕时间码格式无效。"))?;
    let minutes: i64 = parts[1]
        .parse()
        .map_err(|_| VediaError::new("invalid_srt", "字幕时间码格式无效。"))?;
    let seconds: f64 = parts[2]
        .parse()
        .map_err(|_| VediaError::new("invalid_srt", "字幕时间码格式无效。"))?;
    Ok(((hours * 3600 + minutes * 60) as f64 * 1_000_000.0 + seconds * 1_000_000.0).round() as i64)
}

fn strip_srt_tags(line: &str) -> String {
    let mut out = String::new();
    let mut skipping = false;
    for ch in line.chars() {
        match ch {
            '<' => skipping = true,
            '>' => skipping = false,
            _ if !skipping => out.push(ch),
            _ => {}
        }
    }
    out.trim().to_string()
}

/// Map standard SRT cues onto the current output timeline. Style stays in the
/// project; SRT itself remains plain text plus timestamps.
pub fn apply_srt_to_project(project: &mut Project, raw: &str) -> Result<usize, VediaError> {
    let cues = parse_srt(raw)?;
    let assembled = project.assemble_active_episode();
    if assembled.is_empty() {
        return Err(VediaError::new("empty_episode", "本集没有镜头。"));
    }
    let mut assigned = 0usize;
    let episode_id = project.active_episode_id.clone();
    let mut shot_texts: Vec<(String, String)> = Vec::new();
    for shot in &assembled {
        let start = shot.timeline_start_us;
        let end = shot.timeline_start_us + shot.duration_us;
        let mut texts = Vec::new();
        for cue in &cues {
            let overlap = cue.end_us.min(end) - cue.start_us.max(start);
            if overlap > 0 {
                texts.push(cue.text.clone());
            }
        }
        if !texts.is_empty() {
            shot_texts.push((shot.shot_id.clone(), texts.join("\n")));
        }
    }
    if let Some(episode) = project.episodes.iter_mut().find(|ep| ep.id == episode_id) {
        for scene in &mut episode.scenes {
            for shot in &mut scene.shots {
                if let Some((_, text)) = shot_texts.iter().find(|(id, _)| id == &shot.id) {
                    shot.dialogue_text = text.clone();
                    shot.subtitle_enabled = true;
                    assigned += 1;
                }
            }
        }
    }
    if assigned == 0 {
        return Err(VediaError::new(
            "srt_unmatched",
            "字幕时间轴与当前镜头对不上，请先核对入出点。",
        ));
    }
    Ok(assigned)
}

pub fn write_ass(
    path: &Path,
    shots: &[AssembledShot],
    style: &SubtitleStyle,
    width: u32,
    height: u32,
) -> Result<bool, VediaError> {
    let mut events = String::new();
    for shot in shots {
        if !shot.subtitle_enabled || shot.dialogue_text.trim().is_empty() {
            continue;
        }
        let text = shot
            .dialogue_text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(escape_ass)
            .collect::<Vec<_>>()
            .join("\\N");
        events.push_str(&format!(
            "Dialogue: 0,{},{},Default,,0,0,0,,{}\n",
            ass_timestamp(shot.timeline_start_us),
            ass_timestamp(shot.timeline_start_us + shot.duration_us),
            text
        ));
    }
    if events.is_empty() {
        return Ok(false);
    }
    let font = subtitle_font();
    let scaled = ((style.font_size as f32) * (height as f32) / 1080.0)
        .round()
        .clamp(16.0, 160.0) as u32;
    let (align, margin_v) = match style.position.as_str() {
        "top" => (8, (height as f32 * 0.08) as u32),
        "center" => (5, 0),
        "lower_third" => (2, (height as f32 * 0.18) as u32),
        _ => (2, (height as f32 * 0.08) as u32),
    };
    let primary = ass_color(&style.color, 0.0);
    let outline = if style.outline {
        style.outline_width
    } else {
        0
    };
    let (border_style, back) = if style.background {
        (3, ass_color("#000000", 1.0 - style.background_opacity))
    } else {
        (1, ass_color("#000000", 0.5))
    };
    let body = format!(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,{font},{scaled},{primary},&H000000FF,&H00000000,{back},0,0,0,0,100,100,0,0,{border_style},{outline},0,{align},40,40,{margin_v},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{events}"
    );
    crate::documents::write_document(path, body.as_bytes())?;
    Ok(true)
}

fn subtitle_font() -> &'static str {
    if cfg!(target_os = "macos") {
        "PingFang SC"
    } else if Path::new("/usr/share/fonts/truetype/wqy/wqy-microhei.ttc").is_file() {
        "WenQuanYi Micro Hei"
    } else {
        "Sans"
    }
}

fn ass_timestamp(us: i64) -> String {
    let stamp = srt_timestamp(us).replace(',', ".");
    // ASS uses H:MM:SS.cs
    let (hms, ms) = stamp.split_once('.').unwrap_or((&stamp, "000"));
    let cs = ms.get(..2).unwrap_or("00");
    let parts: Vec<&str> = hms.split(':').collect();
    format!("{}:{}:{}.{}", parts[0].trim_start_matches('0').if_empty("0"), parts[1], parts[2], cs)
}

trait IfEmpty {
    fn if_empty(self, fallback: &str) -> String;
}
impl IfEmpty for &str {
    fn if_empty(self, fallback: &str) -> String {
        if self.is_empty() {
            fallback.to_string()
        } else {
            self.to_string()
        }
    }
}

fn escape_ass(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace('{', "\\{")
        .replace('}', "\\}")
}

fn ass_color(hex: &str, transparency: f32) -> String {
    let hex = hex.trim_start_matches('#');
    let r = u8::from_str_radix(hex.get(0..2).unwrap_or("FF"), 16).unwrap_or(255);
    let g = u8::from_str_radix(hex.get(2..4).unwrap_or("FF"), 16).unwrap_or(255);
    let b = u8::from_str_radix(hex.get(4..6).unwrap_or("FF"), 16).unwrap_or(255);
    let alpha = (transparency.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("&H{alpha:02X}{b:02X}{g:02X}{r:02X}")
}

pub fn escape_filter_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "\\\\")
        .replace(':', "\\:")
        .replace('\'', "\\'")
        .replace('[', "\\[")
        .replace(']', "\\]")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Project, Shot};

    #[test]
    fn parses_standard_srt_and_strips_tags() {
        let cues = parse_srt(
            "1\n00:00:00,000 --> 00:00:01,500\n<b>第一句</b>\n\n2\n00:00:01,500 --> 00:00:03,000\n第二句\n还有一行\n",
        )
        .unwrap();
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].text, "第一句");
        assert_eq!(cues[1].end_us, 3_000_000);
        assert!(cues[1].text.contains("还有一行"));
    }

    #[test]
    fn import_maps_cues_onto_shots_without_changing_style_contract() {
        let mut project = Project::new("字幕", "9:16", "25/1");
        project.episodes[0].scenes[0].shots[0].fallback_duration_us = 2_000_000;
        project.episodes[0].scenes[0]
            .shots
            .push(Shot::new(2, "镜头 2"));
        project.episodes[0].scenes[0].shots[1].fallback_duration_us = 2_000_000;
        let assigned = apply_srt_to_project(
            &mut project,
            "1\n00:00:00,000 --> 00:00:02,000\n开场\n\n2\n00:00:02,000 --> 00:00:04,000\n下一镜\n",
        )
        .unwrap();
        assert_eq!(assigned, 2);
        assert_eq!(
            project.episodes[0].scenes[0].shots[1].dialogue_text,
            "下一镜"
        );
        assert!(project.episodes[0].scenes[0].shots[0].subtitle_enabled);
    }
}
