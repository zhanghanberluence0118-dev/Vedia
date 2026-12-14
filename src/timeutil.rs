use crate::error::VediaError;

pub const TIMEBASE: &str = "1000000/1";

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Parse `num/den` or a plain integer (`25` → 25/1).
pub fn parse_ratio(text: &str) -> Option<(i64, i64)> {
    let text = text.trim();
    if text.is_empty() || text == "0/0" || text == "N/A" {
        return None;
    }
    if let Some((n, d)) = text.split_once('/') {
        let n: i64 = n.trim().parse().ok()?;
        let d: i64 = d.trim().parse().ok()?;
        if d == 0 {
            return None;
        }
        Some(reduce(n, d))
    } else {
        let n: i64 = text.parse().ok()?;
        Some((n, 1))
    }
}

pub fn reduce(mut n: i64, mut d: i64) -> (i64, i64) {
    if d < 0 {
        n = -n;
        d = -d;
    }
    let g = gcd(n.abs(), d.abs());
    if g == 0 {
        (n, d)
    } else {
        (n / g, d / g)
    }
}

fn gcd(mut a: i64, mut b: i64) -> i64 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a
}

pub fn ratio_string(n: i64, d: i64) -> String {
    let (n, d) = reduce(n, d);
    format!("{n}/{d}")
}

/// One project frame, in microseconds. Integer division toward zero.
pub fn frame_duration_us(fps: &str) -> i64 {
    let (n, d) = parse_ratio(fps).unwrap_or((25, 1));
    if n <= 0 {
        return 40_000;
    }
    (1_000_000 * d) / n
}

pub fn us_to_ffmpeg(us: i64) -> String {
    let us = us.max(0);
    format!("{}.{:06}", us / 1_000_000, us % 1_000_000)
}

pub fn us_to_millis(us: i64) -> i64 {
    (us.max(0) + 500) / 1000
}

/// Decimal seconds for display. The stored timeline never uses this value.
pub fn format_secs(us: i64) -> String {
    let sign = if us < 0 { "-" } else { "" };
    let us = us.abs();
    let secs = us / 1_000_000;
    let ms = (us % 1_000_000) / 1000;
    format!("{sign}{secs}.{ms:03}")
}

pub fn parse_seconds_to_us(text: &str) -> Result<i64, VediaError> {
    let text = text.trim();
    if text.is_empty() || text == "N/A" {
        return Err(VediaError::new("invalid_time", "缺少时长"));
    }
    let (neg, text) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (whole, frac) = match text.split_once('.') {
        Some((w, f)) => (w, f),
        None => (text, ""),
    };
    if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return Err(VediaError::new(
            "invalid_time",
            format!("无法解析时间 {text}"),
        ));
    }
    let whole: i64 = whole
        .parse()
        .map_err(|_| VediaError::new("invalid_time", format!("无法解析时间 {text}")))?;
    let mut digits = [b'0'; 6];
    for (i, b) in frac.bytes().take(6).enumerate() {
        if !b.is_ascii_digit() {
            break;
        }
        digits[i] = b;
    }
    let frac_us: i64 = std::str::from_utf8(&digits)
        .unwrap_or("0")
        .parse()
        .unwrap_or(0);
    let us = whole.saturating_mul(1_000_000).saturating_add(frac_us);
    Ok(if neg { -us } else { us })
}

pub fn ffmpeg_rate(fps: &str) -> String {
    match parse_ratio(fps) {
        Some((n, 1)) => n.to_string(),
        Some((n, d)) => format!("{n}/{d}"),
        None => "25".to_string(),
    }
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

pub fn parse_timecode_to_us(text: &str) -> Option<i64> {
    let text = text.trim();
    let text = text.split_whitespace().next().unwrap_or(text);
    let parts: Vec<&str> = text.split(':').collect();
    let (h, m, sec) = match parts.as_slice() {
        [minutes, sec] => (0i64, minutes.parse::<i64>().ok()?, *sec),
        [hours, minutes, sec] => (
            hours.parse::<i64>().ok()?,
            minutes.parse::<i64>().ok()?,
            *sec,
        ),
        _ => return None,
    };
    let sec = sec.replace(',', ".");
    let (whole, frac) = match sec.split_once('.') {
        Some((whole, frac)) => (whole, frac),
        None => (sec.as_str(), ""),
    };
    let s: i64 = whole.parse().ok()?;
    let mut digits = [b'0'; 6];
    for (i, b) in frac.bytes().take(6).enumerate() {
        if b.is_ascii_digit() {
            digits[i] = b;
        }
    }
    // ASS uses centiseconds. Callers that need centiseconds pad before parsing
    // by converting to milliseconds. Here the fraction is treated as microseconds
    // only when 3+ digits; 1–2 digits are centiseconds (ASS).
    let frac_us = if frac.len() <= 2 && !frac.is_empty() {
        let cs: i64 = std::str::from_utf8(&digits[..2]).ok()?.parse().ok()?;
        cs * 10_000
    } else {
        let us: i64 = std::str::from_utf8(&digits).ok()?.parse().ok()?;
        us
    };
    Some(((h * 3600 + m * 60 + s) * 1_000_000) + frac_us)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seconds_round_trip_without_float() {
        assert_eq!(parse_seconds_to_us("8.000000").unwrap(), 8_000_000);
        assert_eq!(parse_seconds_to_us("1.5").unwrap(), 1_500_000);
        assert_eq!(parse_seconds_to_us("0.04").unwrap(), 40_000);
        assert_eq!(us_to_ffmpeg(1_500_000), "1.500000");
        assert_eq!(frame_duration_us("25/1"), 40_000);
        assert_eq!(frame_duration_us("30000/1001"), 33_366);
    }

    #[test]
    fn timecodes() {
        assert_eq!(parse_timecode_to_us("00:00:01,500").unwrap(), 1_500_000);
        assert_eq!(parse_timecode_to_us("00:00:01.180").unwrap(), 1_180_000);
        assert_eq!(parse_timecode_to_us("0:00:01.18").unwrap(), 1_180_000);
        assert_eq!(srt_timestamp(1_180_000), "00:00:01,180");
    }
}
