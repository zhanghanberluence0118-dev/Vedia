//! A fast-start MOV can retain its full sample table after an interrupted
//! copy. At an exact packet boundary FFmpeg may report a successful EOF.
//! Matroska can emit an error on read-ahead even for a valid selection.
//! Only check for explicit short media-data boxes / segments. Verify just
//! the selected clocks. Normal sources never get an extra packet probe.
use super::{capture, details, geometry};
use serde_json::Value;
use std::{
    fs::File,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
    process::{Command, Stdio},
    sync::atomic::AtomicBool,
    time::Duration,
};

fn short_mdat(file: &mut (impl Read + Seek), length: u64) -> io::Result<bool> {
    let mut offset = 0;
    // Read only top-level headers. Seek over data, including the movie
    // index. Do not walk every fragment of a long segmented recording.
    for _ in 0..64 {
        if length - offset < 8 {
            break;
        }
        file.seek(SeekFrom::Start(offset))?;
        let mut header = [0; 8];
        file.read_exact(&mut header)?;
        let (size, min) = match u32::from_be_bytes(header[..4].try_into().unwrap()) {
            0 => break, // An open-ended box has no declared byte count.
            1 => {
                let mut wide = [0; 8];
                file.read_exact(&mut wide)?;
                (u64::from_be_bytes(wide), 16)
            }
            size => (u64::from(size), 8),
        };
        if size < min {
            break;
        }
        if size > length - offset {
            return Ok(&header[4..] == b"mdat");
        }
        offset += size;
    }
    Ok(false)
}

// EBML element sizes are 1–8 byte integers. An all-ones payload means
// unknown size, common for a live recording. Do not flag those files.
fn ebml_size(reader: &mut impl Read) -> Option<u64> {
    let mut first = [0u8];
    reader.read_exact(&mut first).ok()?;
    let rest = first[0].leading_zeros();
    if rest == 8 {
        return None;
    }
    let mut value = u64::from(first[0] & (0x7f >> rest));
    for _ in 0..rest {
        reader.read_exact(&mut first).ok()?;
        value = value * 256 + u64::from(first[0]);
    }
    (value != (1 << (7 * (rest + 1))) - 1).then_some(value)
}

// Check only the common layout with a finite Segment immediately after
// the EBML header. No scanning, nested parsing or inference from file size.
fn short_segment(file: &mut (impl Read + Seek), length: u64) -> Option<bool> {
    let mut id = [0; 4];
    file.read_exact(&mut id).ok()?;
    if id != [0x1a, 0x45, 0xdf, 0xa3] {
        return None;
    }
    let header = ebml_size(file)?;
    file.seek(SeekFrom::Current(header as i64)).ok()?;
    file.read_exact(&mut id).ok()?;
    if id != [0x18, 0x53, 0x80, 0x67] {
        return None;
    }
    let segment = ebml_size(file)?;
    Some(segment > length.checked_sub(file.stream_position().ok()?)?)
}

#[derive(Clone, Copy)]
pub(super) struct Partial {
    format: &'static str,
    origin: i64,
    tracks: [Option<(i64, i64)>; 2],
}

impl Partial {
    pub fn from_path(path: &Path, value: &Value) -> Option<Self> {
        let format = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "mov" | "mp4" | "m4v" | "m4a" => "mov",
            "mkv" | "webm" => "matroska",
            _ => return None,
        };
        Self::inspect(&mut File::open(path).ok()?, format, value)
    }

    pub fn inspect(file: &mut File, format: &'static str, value: &Value) -> Option<Self> {
        file.rewind().ok()?;
        let length = file.metadata().ok()?.len();
        let short = match format {
            "mov" => short_mdat(file, length).ok()?,
            "matroska" => short_segment(file, length)?,
            _ => false,
        };
        if !short {
            return None;
        }
        let origin = details::start_us(&value["format"]).unwrap_or(0);
        let timing = |s: &Value| {
            let start = details::start_us(s).unwrap_or(origin);
            let end = details::duration_us(s).map_or(i64::MAX, |d| start.saturating_add(d));
            (start, end)
        };
        let video = geometry::video_stream(value);
        let audio = value["streams"]
            .as_array()?
            .iter()
            .find(|s| s["codec_type"] == "audio");
        Some(Self {
            format,
            origin,
            tracks: [video.map(timing), audio.map(timing)],
        })
    }

    pub fn covers(
        &self,
        ffprobe: &Path,
        source: &mut File,
        required: [i64; 2],
        cancel: &AtomicBool,
    ) -> bool {
        for ((track, through), selector) in
            self.tracks.into_iter().zip(required).zip(["V:0", "a:0"])
        {
            if through <= 0 {
                continue;
            }
            let Some((start, end)) = track else {
                return false;
            };
            // A camera track may legitimately end before its partner. Never
            // require a late microphone to have samples in a silent lead-in.
            let target = end.min(self.origin.saturating_add(through));
            if target <= start {
                continue;
            }
            let seconds = target as f64 / 1_000_000.;
            let interval = format!("{:.6}%{:.6}", (seconds - 0.25).max(0.), seconds + 0.1);
            let mut cmd = Command::new(ffprobe);
            cmd.args([
                "-v",
                "error",
                "-threads",
                "1",
                "-protocol_whitelist",
                "fd",
                "-f",
                self.format,
            ]);
            if self.format == "mov" {
                cmd.args(["-enable_drefs", "0", "-use_absolute_path", "0"]);
            }
            let Ok(input) = source.rewind().and_then(|_| source.try_clone()) else {
                return false;
            };
            cmd.args([
                "-fd",
                "0",
                "-select_streams",
                selector,
                "-read_intervals",
                &interval,
                "-show_entries",
                "packet=pts_time,duration_time,flags",
                "-of",
                "compact=p=0:nk=1",
                "-i",
                "fd:",
            ])
            .stdin(Stdio::from(input));
            // Matroska timestamps may be rounded to milliseconds.
            let tolerance = if self.format == "matroska" {
                0.001
            } else {
                0.000002
            };
            let reached = capture::read(cmd, cancel, Duration::from_secs(15), |pipe| {
                let mut reached = false;
                for line in BufReader::new(pipe.take(1024 * 1024)).lines() {
                    let line = line.ok()?;
                    let mut fields = line.split('|');
                    let Ok(pts) = fields.next()?.parse::<f64>() else {
                        continue;
                    };
                    let duration = fields.next()?.parse::<f64>().unwrap_or(0.);
                    let end = pts + duration;
                    if !fields.next()?.contains('C')
                        && end.is_finite()
                        && end + tolerance >= seconds
                    {
                        reached = true;
                    }
                }
                Some(reached)
            });
            if reached != Some(true) {
                return false;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_live_segment_with_an_unknown_size_is_not_a_short_copy() {
        let header = b"\x1a\x45\xdf\xa3\x80\x18\x53\x80\x67";
        let check = |size: &[u8]| {
            let raw = [header.as_slice(), size].concat();
            short_segment(&mut io::Cursor::new(&raw), raw.len() as u64)
        };
        assert_eq!(check(&[0xff]), None);
        assert_eq!(check(&[1, 255, 255, 255, 255, 255, 255, 255]), None);
        assert_eq!(check(&[0x80]), Some(false));
        assert_eq!(check(&[0x40, 1]), Some(true));
        assert_eq!(check(&[1, 0, 0, 0, 0, 0, 0, 1]), Some(true));
    }

    #[test]
    fn only_a_declared_short_media_box_triggers_packet_verification() {
        let check = |b: &[u8]| short_mdat(&mut io::Cursor::new(b), b.len() as u64).unwrap();
        assert!(!check(b"\0\0\0\0mdatunfinished"));
        assert!(!check(b"\0\0\0\x10moovother"));
        assert!(!check(b"\0\0\0\x08free\0\0\0\x0cmdatdata"));
        assert!(check(b"\0\0\0\x08free\0\0\0\x0cmdatda"));
        assert!(check(b"\0\0\0\x01mdat\0\0\0\x01\0\0\0\0"));
        assert!(!check(b"\0\0\0\x01mdat\0\0\0\0\0\0\0\x10"));
    }
}
