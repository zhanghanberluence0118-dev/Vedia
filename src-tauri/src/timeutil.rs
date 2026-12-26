pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

pub fn parse_fps(fps: &str) -> (i64, i64) {
    match fps.trim() {
        "24/1" | "24" => (24, 1),
        "25/1" | "25" => (25, 1),
        "30/1" | "30" => (30, 1),
        "30000/1001" | "29.97" => (30000, 1001),
        "60/1" | "60" => (60, 1),
        other => {
            if let Some((n, d)) = other.split_once('/') {
                if let (Ok(n), Ok(d)) = (n.trim().parse::<i64>(), d.trim().parse::<i64>()) {
                    if n > 0 && d > 0 {
                        return (n, d);
                    }
                }
            }
            (25, 1)
        }
    }
}

pub fn ffmpeg_rate(fps: &str) -> String {
    let (n, d) = parse_fps(fps);
    if d == 1 {
        n.to_string()
    } else {
        format!("{n}/{d}")
    }
}

pub fn us_to_ffmpeg(us: i64) -> String {
    let us = us.max(0);
    format!("{}.{:06}", us / 1_000_000, us % 1_000_000)
}

/// Round an absolute timestamp onto the project frame grid.
pub fn frame_at(us: i64, fps: &str) -> i64 {
    let (n, d) = parse_fps(fps);
    let denominator = i128::from(d) * 1_000_000;
    ((i128::from(us.max(0)) * i128::from(n) + denominator / 2) / denominator) as i64
}

pub fn frames_to_us(frames: i64, fps: &str) -> i64 {
    let (n, d) = parse_fps(fps);
    let frames = frames.max(0);
    ((i128::from(frames) * i128::from(d) * 1_000_000 + i128::from(n) / 2) / i128::from(n)) as i64
}

/// FCPXML rational time on the frame grid, e.g. `1001/30000s`.
pub fn frames_to_fcpxml(frames: i64, fps: &str) -> String {
    let (n, d) = parse_fps(fps);
    let frames = frames.max(0);
    if frames == 0 {
        return "0s".into();
    }
    let numerator = frames * d;
    if numerator % n == 0 {
        format!("{}s", numerator / n)
    } else {
        format!("{numerator}/{n}s")
    }
}

pub fn snap_us(us: i64, fps: &str) -> i64 {
    frames_to_us(frame_at(us, fps), fps)
}

pub fn us_to_millis(us: i64) -> i64 {
    (us.max(0) + 500) / 1000
}

pub fn srt_timestamp(us: i64) -> String {
    let us = us.max(0);
    let total_ms = us / 1000;
    let h = total_ms / 3_600_000;
    let m = (total_ms % 3_600_000) / 60_000;
    let s = (total_ms % 60_000) / 1000;
    let ms = total_ms % 1000;
    format!("{h:02}:{m:02}:{s:02},{ms:03}")
}

/// Convert linear volume (0.0..=2.0) to decibels for FCPXML.
pub fn linear_to_db(vol: f32) -> f32 {
    if vol <= 0.0001 {
        -96.0
    } else {
        20.0 * vol.log10()
    }
}
