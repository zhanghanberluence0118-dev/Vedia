use crate::error::VediaError;
use crate::model::SubtitleCue;
use crate::timeutil::{self, parse_timecode_to_us, srt_timestamp};

pub fn parse_subtitle(text: &str, extension: &str) -> Result<Vec<SubtitleCue>, VediaError> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let cues = match extension {
        "srt" => parse_srt(&text)?,
        "vtt" => parse_vtt(&text)?,
        "ass" => parse_ass(&text)?,
        _ => {
            return Err(VediaError::new(
                "unsupported_extension",
                "字幕只支持 .srt、.vtt 和 .ass",
            ))
        }
    };
    if cues.is_empty() {
        return Err(VediaError::new(
            "invalid_subtitle",
            "没有从字幕文件里解析出任何一条台词。请确认它是 UTF-8 的 SRT、VTT 或 ASS。",
        ));
    }
    Ok(cues)
}

pub fn to_srt(cues: &[SubtitleCue]) -> String {
    let mut ordered = cues.to_vec();
    ordered.sort_by_key(|c| (c.start_us, c.end_us));
    let mut out = String::new();
    for (index, cue) in ordered.iter().enumerate() {
        if index > 0 {
            out.push('\n');
        }
        out.push_str(&format!(
            "{}\n{} --> {}\n{}\n",
            index + 1,
            srt_timestamp(cue.start_us),
            srt_timestamp(cue.end_us),
            cue.text.replace("\r\n", "\n").trim_end()
        ));
    }
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

fn cue(start: i64, end: i64, text: String) -> Option<SubtitleCue> {
    let text = text.trim().to_string();
    if text.is_empty() || end <= start {
        return None;
    }
    Some(SubtitleCue {
        id: timeutil::new_id(),
        start_us: start,
        end_us: end,
        text,
        shot_id: None,
        follows_shot: false,
    })
}

fn parse_srt(text: &str) -> Result<Vec<SubtitleCue>, VediaError> {
    let mut cues = Vec::new();
    let blocks = text.split("\n\n");
    for block in blocks {
        let lines: Vec<&str> = block.lines().filter(|l| !l.trim().is_empty()).collect();
        if lines.is_empty() {
            continue;
        }
        let time_index = lines.iter().position(|l| l.contains("-->"));
        let Some(time_index) = time_index else {
            continue;
        };
        let Some((start, end)) = split_arrow(lines[time_index]) else {
            continue;
        };
        let body = lines[time_index + 1..].join("\n");
        if let Some(item) = cue(start, end, body) {
            cues.push(item);
        }
    }
    Ok(cues)
}

fn parse_vtt(text: &str) -> Result<Vec<SubtitleCue>, VediaError> {
    let mut cues = Vec::new();
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("WEBVTT")
            || trimmed.starts_with("NOTE")
            || trimmed.starts_with("STYLE")
            || trimmed.starts_with("REGION")
        {
            if trimmed.starts_with("NOTE")
                || trimmed.starts_with("STYLE")
                || trimmed.starts_with("REGION")
            {
                while let Some(next) = lines.peek() {
                    if next.trim().is_empty() {
                        break;
                    }
                    lines.next();
                }
            }
            continue;
        }
        let time_line = if trimmed.contains("-->") {
            trimmed
        } else if lines.peek().is_some_and(|next| next.contains("-->")) {
            lines.next().unwrap().trim()
        } else {
            continue;
        };
        let Some((start, end)) = split_arrow(time_line) else {
            continue;
        };
        let mut body = Vec::new();
        while let Some(next) = lines.peek() {
            if next.trim().is_empty() {
                break;
            }
            body.push(lines.next().unwrap());
        }
        if let Some(item) = cue(start, end, body.join("\n")) {
            cues.push(item);
        }
    }
    Ok(cues)
}

fn parse_ass(text: &str) -> Result<Vec<SubtitleCue>, VediaError> {
    let mut cues = Vec::new();
    let mut field_count = 10usize;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Format:") {
            field_count = rest.split(',').count().max(10);
            continue;
        }
        let Some(rest) = trimmed.strip_prefix("Dialogue:") else {
            continue;
        };
        let parts: Vec<&str> = rest.trim().splitn(field_count, ',').collect();
        if parts.len() < 3 {
            continue;
        }
        let Some(start) = parse_timecode_to_us(parts[1].trim()) else {
            continue;
        };
        let Some(end) = parse_timecode_to_us(parts[2].trim()) else {
            continue;
        };
        let raw = if parts.len() == field_count {
            parts[field_count - 1]
        } else {
            parts.last().copied().unwrap_or("")
        };
        if let Some(item) = cue(start, end, strip_ass_text(raw)) {
            cues.push(item);
        }
    }
    Ok(cues)
}

fn strip_ass_text(text: &str) -> String {
    let mut out = String::new();
    let mut depth = 0i32;
    for ch in text.chars() {
        match ch {
            '{' => depth += 1,
            '}' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out.replace("\\N", "\n")
        .replace("\\n", "\n")
        .replace("\\h", " ")
}

fn split_arrow(line: &str) -> Option<(i64, i64)> {
    let (left, right) = line.split_once("-->")?;
    let start = parse_timecode_to_us(left.trim())?;
    let end = parse_timecode_to_us(right.trim())?;
    Some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn srt_vtt_and_ass_keep_time_and_text_only() {
        let srt = "1\n00:00:01,000 --> 00:00:03,500\n你好\n世界\n\n2\n00:00:04,000 --> 00:00:05,000\n第二句\n";
        let cues = parse_subtitle(srt, "srt").unwrap();
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_us, 1_000_000);
        assert_eq!(cues[0].end_us, 3_500_000);
        assert_eq!(cues[0].text, "你好\n世界");
        let exported = to_srt(&cues);
        assert!(exported.contains("你好\n世界"));
        assert!(exported.contains("00:00:01,000 --> 00:00:03,500"));

        let vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.500\n你好\n";
        let cues = parse_subtitle(vtt, "vtt").unwrap();
        assert_eq!(cues[0].text, "你好");
        assert_eq!(cues[0].end_us, 3_500_000);

        let ass = "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.18,0:00:03.50,Default,,0,0,0,,{\\i1}你好{\\i0}\\N世界\n";
        let cues = parse_subtitle(ass, "ass").unwrap();
        assert_eq!(cues[0].start_us, 1_180_000);
        assert_eq!(cues[0].end_us, 3_500_000);
        assert_eq!(cues[0].text, "你好\n世界");
    }
}
