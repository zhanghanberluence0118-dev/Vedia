pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Match the browser's integer, rational and legacy NTSC rate spellings.
/// Frame boundaries are represented in integer microseconds. The components
/// must fit the v2 settings and even one frame must span at least one tick.
pub(crate) fn checked_fps(fps: &str) -> Option<(i64, i64)> {
    let rate = fps.trim();
    match rate {
        "23.976" => return Some((24000, 1001)),
        "29.97" => return Some((30000, 1001)),
        "59.94" => return Some((60000, 1001)),
        _ => {}
    }
    let (num, den) = rate.split_once('/').unwrap_or((rate, "1"));
    let part = |text: &str| {
        let text = text.trim();
        if !text.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        text.parse::<u32>().ok().filter(|&v| v > 0).map(i64::from)
    };
    let (num, den) = (part(num)?, part(den)?);
    (num <= 1_000_000 * den).then_some((num, den))
}

/// Retain the historical default for callers that don't validate documents.
pub fn parse_fps(fps: &str) -> (i64, i64) {
    checked_fps(fps).unwrap_or((25, 1))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_rate_consumer_uses_the_same_fraction() {
        for (input, num, den) in [
            ("12", 12, 1),
            (" 48 ", 48, 1),
            ("48/1", 48, 1),
            ("120", 120, 1),
            (" 30000 / 1001 ", 30000, 1001),
            ("23.976", 24000, 1001),
            ("29.97", 30000, 1001),
            ("59.94", 60000, 1001),
            ("125 / 4", 125, 4),
        ] {
            assert_eq!(checked_fps(input), Some((num, den)));
            assert_eq!(parse_fps(input), (num, den));
            assert_eq!(
                ffmpeg_rate(input),
                if den == 1 {
                    num.to_string()
                } else {
                    format!("{num}/{den}")
                }
            );
        }
        for input in [
            "",
            "0",
            "0/1",
            "24/0",
            "/1",
            "25/",
            "1/2/3",
            "-30",
            "1.2",
            "NaN",
            "1000001",
            "4294967296/5000",
            "1/4294967296",
        ] {
            assert_eq!(checked_fps(input), None);
            assert_eq!(parse_fps(input), (25, 1));
        }
    }
}
