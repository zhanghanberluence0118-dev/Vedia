//! Parse FFmpeg `-progress` lines into frame-level export percentages.

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ProgressTick {
    pub frame: Option<u64>,
    pub time_us: Option<i64>,
    pub done: bool,
}

pub fn parse_ffmpeg_progress_line(line: &str) -> Option<ProgressTick> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    let (key, value) = line.split_once('=')?;
    let mut tick = ProgressTick::default();
    match key {
        "frame" => {
            tick.frame = value.parse().ok();
        }
        "out_time_us" => {
            tick.time_us = parse_time_us(value);
        }
        "out_time_ms" => {
            // Historical FFmpeg quirk: out_time_ms is microseconds.
            tick.time_us = parse_time_us(value);
        }
        "out_time" => {
            tick.time_us = parse_timestamp_us(value);
        }
        "progress" => {
            tick.done = value == "end";
        }
        _ => return None,
    }
    if tick.frame.is_none() && tick.time_us.is_none() && !tick.done {
        None
    } else {
        Some(tick)
    }
}

fn parse_time_us(value: &str) -> Option<i64> {
    if value == "N/A" {
        return None;
    }
    value.parse::<i64>().ok().filter(|v| *v >= 0)
}

fn parse_timestamp_us(value: &str) -> Option<i64> {
    if value == "N/A" {
        return None;
    }
    let mut parts = value.split(':');
    let hours: f64 = parts.next()?.parse().ok()?;
    let minutes: f64 = parts.next()?.parse().ok()?;
    let seconds: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let us = ((hours * 3600.0 + minutes * 60.0 + seconds) * 1_000_000.0).round() as i64;
    (us >= 0).then_some(us)
}

pub fn progress_percent(tick: &ProgressTick, duration_us: i64, total_frames: Option<u64>) -> Option<u8> {
    if tick.done {
        return Some(99);
    }
    if let Some(time) = tick.time_us {
        return Some((time.saturating_mul(100) / duration_us.max(1)).clamp(0, 99) as u8);
    }
    if let (Some(frame), Some(total)) = (tick.frame, total_frames) {
        if total > 0 {
            return Some(((frame.saturating_mul(100)) / total).clamp(0, 99) as u8);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_frame_and_time_progress_lines() {
        let frame = parse_ffmpeg_progress_line("frame=42").unwrap();
        assert_eq!(frame.frame, Some(42));
        let time = parse_ffmpeg_progress_line("out_time_us=1500000").unwrap();
        assert_eq!(time.time_us, Some(1_500_000));
        let stamp = parse_ffmpeg_progress_line("out_time=00:00:01.500000").unwrap();
        assert_eq!(stamp.time_us, Some(1_500_000));
        assert!(parse_ffmpeg_progress_line("out_time_us=N/A").is_none());
        assert_eq!(
            progress_percent(&time, 3_000_000, None),
            Some(50)
        );
        assert_eq!(
            progress_percent(&frame, 3_000_000, Some(84)),
            Some(50)
        );
        let end = parse_ffmpeg_progress_line("progress=end").unwrap();
        assert!(end.done);
    }
}
