use crate::error::VediaError;
use crate::media::interchange;
use crate::model::{Asset, AssetKind, Project, Take};
use crate::timeutil::{linear_to_db, parse_fps};
use serde::Serialize;
use std::collections::HashMap;
#[cfg(test)]
use std::fs;
use std::io::Write;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct FcpxmlExportResult {
    pub output_path: String,
    pub clip_count: usize,
    pub total_duration_us: i64,
}

// A shared integer clock represents both complete frames and microseconds.
// For 30000/1001 fps, for example, a frame is 100100 ticks and 1 µs is 3.
struct Clock {
    per_us: i128,
    frame: i128,
}

fn gcd(mut a: i128, mut b: i128) -> i128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

impl Clock {
    fn new(n: i64, d: i64) -> Result<Self, VediaError> {
        let n = i128::from(n);
        let per_us = n / gcd(n, 1_000_000);
        if per_us * 1_000_000 > i128::from(i32::MAX) || d > i64::from(i32::MAX) {
            return Err(VediaError::new(
                "invalid_fps",
                "工程帧率超出 FCPXML 精度范围。",
            ));
        }
        Ok(Self {
            per_us,
            frame: per_us * 1_000_000 / n * i128::from(d),
        })
    }
    fn ticks(&self, us: i64) -> i128 {
        i128::from(us) * self.per_us
    }
    fn boundary(&self, us: i64) -> i128 {
        (self.ticks(us) + self.frame / 2) / self.frame * self.frame
    }
    fn time(&self, ticks: i128) -> String {
        if ticks % self.per_us == 0 {
            return us_to_rational((ticks / self.per_us) as i64);
        }
        let denominator = self.per_us * 1_000_000;
        let factor = gcd(ticks, denominator);
        format!("{}/{}s", ticks / factor, denominator / factor)
    }
}

fn gain(take: &Take) -> f32 {
    if take.muted {
        0.0
    } else {
        take.volume
    }
}

struct Resource<'a> {
    asset: &'a Asset,
    uri: String,
    duration: i128,
}

#[derive(Default)]
struct Resources<'a> {
    indices: HashMap<&'a str, usize>,
    entries: Vec<Resource<'a>>,
}

impl<'a> Resources<'a> {
    fn register(&mut self, asset: &'a Asset, duration: i128) -> Result<(), VediaError> {
        if let Some(&index) = self.indices.get(asset.id.as_str()) {
            let item = &mut self.entries[index];
            item.duration = item.duration.max(duration);
            return Ok(());
        }
        let uri = path_to_file_uri(&asset.source_path).ok_or_else(|| {
            VediaError::new(
                "invalid_media_path",
                format!("「{}」缺少有效的绝对路径，请先重连素材。", asset.file_name),
            )
        })?;
        self.indices.insert(&asset.id, self.entries.len());
        self.entries.push(Resource {
            asset,
            uri,
            duration,
        });
        Ok(())
    }

    fn id(&self, asset: &Asset) -> usize {
        self.indices[asset.id.as_str()] + 2
    }

    fn write(&self, out: &mut dyn Write, clock: &Clock) -> std::io::Result<()> {
        for (index, item) in self.entries.iter().enumerate() {
            let asset = item.asset;
            writeln!(
                out,
                "    <asset id=\"r{}\" name=\"{}\" start=\"0s\" duration=\"{}\" hasVideo=\"{}\" hasAudio=\"{}\">\n      <media-rep kind=\"original-media\" src=\"{}\"/>\n    </asset>",
                index + 2,
                xml_escape(&asset.file_name),
                clock.time(item.duration),
                u8::from(asset.kind != AssetKind::Audio),
                u8::from(asset.has_audio),
                xml_escape(&item.uri)
            )?;
        }
        Ok(())
    }
}

fn volume(gain: f32, (head, tail): (i64, i64)) -> String {
    let db = linear_to_db(gain);
    if head == 0 && tail == 0 {
        return format!("<adjust-volume amount=\"{db:.2}dB\"/>");
    }
    let mut fades = String::new();
    for (tag, length) in [("fadeIn", head), ("fadeOut", tail)] {
        if length > 0 {
            fades.push_str(&format!(
                "<{tag} type=\"linear\" duration=\"{}\"/>",
                us_to_rational(length)
            ));
        }
    }
    format!(
        "<adjust-volume><param name=\"amount\" value=\"{db:.2}dB\">{fades}</param></adjust-volume>"
    )
}

fn audio_rate(rate: u32) -> Result<&'static str, VediaError> {
    match rate {
        32000 => Ok("32k"),
        44100 => Ok("44.1k"),
        48000 => Ok("48k"),
        88200 => Ok("88.2k"),
        96000 => Ok("96k"),
        176400 => Ok("176.4k"),
        192000 => Ok("192k"),
        _ => Err(VediaError::new(
            "invalid_sample_rate",
            "工程采样率不受 FCPXML 支持。",
        )),
    }
}

#[derive(Clone)]
struct Connection<'a> {
    lane: usize,
    asset: &'a Asset,
    label: &'a str,
    local: i128,
    start_us: i64,
    length: i128,
    gain: f32,
    fades: (i64, i64),
}

fn write_spine(
    out: &mut dyn Write,
    assembled: &[interchange::Clip<'_>],
    cuts: &[i128],
    audio: &[Vec<Connection<'_>>],
    resources: &Resources<'_>,
    clock: &Clock,
) -> std::io::Result<()> {
    for (index, shot) in assembled.iter().enumerate() {
        let offset = clock.time(cuts[index]);
        let duration = cuts[index + 1] - cuts[index];
        let dur = clock.time(duration);
        let name = xml_escape(shot.title);
        let parent_start = shot.picture.map_or(0, |s| s.take.trim_in_us);
        let parent_offset = us_to_rational(parent_start);
        let closing = if let Some(picture) = shot.picture {
            let asset = picture.asset;
            let take = picture.take;
            let pref = resources.id(asset);
            let enable = if asset.has_audio && gain(take) > 0.0 {
                "all"
            } else {
                "video"
            };
            // A picture rounded up to the next frame must not include
            // another fraction of a word from the original audio.
            let audio_us = take.trim_out_us - take.trim_in_us;
            let range = if enable == "all" && clock.ticks(audio_us) < duration {
                format!(
                    " audioStart=\"{parent_offset}\" audioDuration=\"{}\"",
                    us_to_rational(audio_us)
                )
            } else {
                String::new()
            };
            writeln!(out,
                "            <asset-clip ref=\"r{pref}\" name=\"{name}\" offset=\"{offset}\" start=\"{parent_offset}\" duration=\"{dur}\" srcEnable=\"{enable}\"{range}>")?;
            if asset.has_audio {
                writeln!(out, "              {}", volume(gain(take), (0, 0)))?;
            }
            "asset-clip"
        } else {
            writeln!(out, "            <gap name=\"{name}\" offset=\"{offset}\" start=\"0s\" duration=\"{dur}\">")?;
            "gap"
        };
        // Connected offsets are relative to the parent's source clock.
        for item in &audio[index] {
            let reference = resources.id(item.asset);
            writeln!(out,
                "              <asset-clip ref=\"r{reference}\" lane=\"-{}\" name=\"{}\" offset=\"{}\" start=\"{}\" duration=\"{}\" srcEnable=\"audio\" enabled=\"{}\">\n                {}\n              </asset-clip>",
                item.lane,
                xml_escape(item.label),
                clock.time(clock.ticks(parent_start) + item.local),
                us_to_rational(item.start_us),
                clock.time(item.length),
                u8::from(item.gain > 0.0),
                volume(item.gain, item.fades),
            )?;
        }
        if let Some(text) = shot.subtitle {
            writeln!(out,
                "              <title ref=\"basicTitle\" lane=\"1\" name=\"{name}\" offset=\"{parent_offset}\" duration=\"{dur}\">\n                <text><text-style>{}</text-style></text>\n              </title>",
                xml_escape(text),
            )?;
        }
        writeln!(out, "            </{closing}>")?;
    }
    Ok(())
}

/// Export the active episode as FCPXML 1.10 with original media references.
pub fn export_fcpxml(
    project: &Project,
    output_path: &Path,
) -> Result<FcpxmlExportResult, VediaError> {
    let empty = || VediaError::new("empty_episode", "当前集没有镜头，无法导出 FCPXML。");
    let ep = project.active_episode().ok_or_else(empty)?;
    let (fps_n, fps_d) = parse_fps(&project.settings.fps);
    // A valid v2 frame rate can be written with large common factors.
    let factor = gcd(i128::from(fps_n), i128::from(fps_d)) as i64;
    let (fps_n, fps_d) = (fps_n / factor, fps_d / factor);
    let clock = Clock::new(fps_n, fps_d)?;
    let rate = audio_rate(project.settings.audio_sample_rate)?;
    if !output_path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("fcpxml"))
    {
        return Err(VediaError::new("invalid_output", "请选择 .fcpxml 文件。"));
    }
    let target = interchange::DocumentTarget::prepare(project, output_path)?;
    let timeline = interchange::timeline(project, ep)?;
    let assembled = &timeline.shots;
    if assembled.is_empty() {
        return Err(empty());
    }
    let nominal = timeline.duration_us;
    // Leave room for a connected clip's offset on its parent's source clock.
    let limit = i128::from(i64::MAX) / 2;
    if clock.ticks(nominal) + clock.frame > limit
        || assembled
            .iter()
            .flat_map(|s| [s.picture, s.voice])
            .flatten()
            .any(|s| clock.ticks(s.take.trim_out_us) > limit)
    {
        return Err(VediaError::new(
            "invalid_duration",
            "本集时长超出 FCPXML 时间范围。",
        ));
    }
    let total = clock.boundary(nominal);
    let total_duration_us = ((total + clock.per_us / 2) / clock.per_us) as i64;
    // As in MP4, round absolute cut positions so adjacent clips always
    // share the same frame, even after a long run of subframe edits.
    let cuts: Vec<_> = assembled
        .iter()
        .map(|s| clock.boundary(s.timeline_start_us))
        .chain(std::iter::once(total))
        .collect();
    if cuts.windows(2).any(|w| w[0] == w[1]) {
        return Err(VediaError::new(
            "short_shot",
            "存在不足一帧的镜头，请调整时长或工程帧率。",
        ));
    }

    // Audio stays on the sample timeline. The frame covering its onset
    // can belong to the preceding shot when a cut rounds up. Clamping
    // each voice to its picture's rounded edges drops or overlaps words.
    let mut audio = vec![Vec::new(); assembled.len()];
    let anchor = |start_us: i64, duration_us: i64| {
        let onset = clock.ticks(start_us);
        let length = clock.ticks(duration_us).min(total - onset);
        if length <= 0 {
            return None;
        }
        let parent = cuts.partition_point(|&cut| cut <= onset) - 1;
        Some((parent, onset - cuts[parent], length))
    };
    for cue in &timeline.music {
        let clip = cue.clip;
        let Some((parent, local, length)) = anchor(clip.timeline_start_us, cue.duration_us) else {
            continue;
        };
        audio[parent].push(Connection {
            lane: cue.index + 2,
            asset: cue.asset,
            label: &clip.label,
            local,
            start_us: clip.trim_in_us,
            length,
            gain: clip.volume,
            fades: clip.fades((length / clock.per_us) as i64),
        });
    }
    for shot in assembled {
        let Some(voice) = shot.voice else {
            continue;
        };
        let take = voice.take;
        let duration = (take.trim_out_us - take.trim_in_us).min(shot.duration_us);
        let Some((parent, local, length)) = anchor(shot.timeline_start_us, duration) else {
            continue;
        };
        let asset = voice.asset;
        audio[parent].push(Connection {
            lane: 1,
            asset,
            label: &asset.file_name,
            local,
            start_us: take.trim_in_us,
            length,
            gain: gain(take),
            fades: (0, 0),
        });
    }
    // Index in first-use order, then write the XML directly to the staging
    // file. Keep the complete frame-rounded hold of *every* use of a photo.
    let mut resources = Resources::default();
    let mut clip_count = 0;
    for (index, shot) in assembled.iter().enumerate() {
        if let Some(picture) = shot.picture {
            let mut duration = clock.ticks(picture.source_duration_us);
            if picture.asset.kind == AssetKind::Image {
                let held = cuts[index + 1] - cuts[index];
                duration = duration.max(clock.ticks(picture.take.trim_in_us) + held);
            }
            resources.register(picture.asset, duration)?;
            clip_count += 1;
        }
        for item in &audio[index] {
            resources.register(item.asset, clock.ticks(item.asset.duration_us))?;
        }
    }
    target.write_document(|out| {
        writeln!(out, r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" frameDuration="{fps_d}/{fps_n}s" width="{}" height="{}"/>
    <effect id="basicTitle" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>"#,
            project.settings.width,
            project.settings.height,
        )?;
        resources.write(out, &clock)?;
        writeln!(out, r#"  </resources>
  <library>
    <event name="{}">
      <project name="{}">
        <sequence format="r1" duration="{}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="{rate}">
          <spine>"#,
            xml_escape(&project.name),
            xml_escape(&ep.title),
            clock.time(total),
        )?;
        write_spine(out, assembled, &cuts, &audio, &resources, &clock)?;
        writeln!(out, r#"          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>"#)
    })?;
    Ok(FcpxmlExportResult {
        output_path: output_path.to_string_lossy().into_owned(),
        clip_count,
        total_duration_us,
    })
}

fn us_to_rational(us: i64) -> String {
    let us = us.max(0);
    if us % 1_000_000 == 0 {
        format!("{}s", us / 1_000_000)
    } else {
        format!("{us}/1000000s")
    }
}

fn path_to_file_uri(path: &str) -> Option<String> {
    if path.contains('\0') {
        return None;
    }
    // Keep literal backslashes on POSIX. Windows drive and UNC paths use
    // slash separators in a URI, including extended-length paths.
    let (mut uri, tail) = if path.starts_with('/') && !path.starts_with("//") {
        ("file://".to_owned(), path.to_owned())
    } else {
        let win = path.replace('\\', "/");
        let extended = win.strip_prefix("//?/");
        let win = extended.unwrap_or(&win);
        let bytes = win.as_bytes();
        if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && &bytes[1..3] == b":/" {
            (format!("file:///{}", &win[..2]), win[2..].to_owned())
        } else {
            let unc = match extended {
                Some(path) => path.strip_prefix("UNC/")?,
                None => win.strip_prefix("//")?,
            };
            let (host, rest) = unc.split_once('/')?;
            if matches!(host, "" | "." | "..")
                || !host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
            {
                return None;
            }
            (format!("file://{host}/"), rest.to_owned())
        }
    };
    if tail.is_empty() || tail.ends_with('/') {
        return None;
    }
    for b in tail.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.~/".contains(&b) {
            uri.push(b as char)
        } else {
            uri.push_str(&format!("%{b:02X}"))
        }
    }
    Some(uri)
}

fn xml_escape(input: &str) -> String {
    let mut result = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '&' => result.push_str("&amp;"),
            '<' => result.push_str("&lt;"),
            '>' => result.push_str("&gt;"),
            '"' => result.push_str("&quot;"),
            '\'' => result.push_str("&apos;"),
            '\r' => {
                chars.next_if_eq(&'\n');
                result.push_str("&#10;");
            }
            '\n' => result.push_str("&#10;"),
            '\t' => result.push_str("&#9;"),
            '\u{0}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => result.push('\u{fffd}'),
            _ => result.push(c),
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Asset, AssetKind, Take, TakeRating};
    use crate::timeutil::new_id;

    #[test]
    fn generates_valid_fcpxml() {
        let mut proj = Project::new("测试短剧", "16:9", "25/1");
        proj.assets.push(Asset {
            id: "a1".into(),
            source_path: "/Users/test/clip 1.mp4".into(),
            file_name: "clip 1.mp4".into(),
            kind: AssetKind::Video,
            duration_us: 5_000_000,
            width: Some(1920),
            height: Some(1080),
            has_audio: true,
            thumbnail_path: None,
            origin: None,
        });
        let shot = &mut proj.episodes[0].scenes[0].shots[0];
        shot.picture_takes.push(Take {
            id: "t1".into(),
            asset_id: "a1".into(),
            label: "v1".into(),
            trim_in_us: 0,
            trim_out_us: 4_000_000,
            volume: 1.0,
            muted: false,
            rating: TakeRating::Normal,
            note: String::new(),
            created_at: "2026-12-17T00:00:00Z".into(),
            origin: None,
        });
        shot.active_picture_id = Some("t1".into());
        shot.picture_takes[0].trim_in_us = 500_000;
        shot.dialogue_text = "A & B".into();
        let mut voice = shot.picture_takes[0].clone();
        voice.id = "v1".into();
        voice.trim_in_us = 100_000;
        shot.active_voice_id = Some(voice.id.clone());
        shot.voice_takes.push(voice);

        let out = std::env::temp_dir().join(format!("vedia-test-{}.fcpxml", new_id()));
        let res = export_fcpxml(&proj, &out).unwrap();
        assert_eq!(res.clip_count, 1);
        let content = fs::read_to_string(&out).unwrap();
        assert!(content.contains("<fcpxml version=\"1.10\">"));
        assert!(content.contains("file:///Users/test/clip%201.mp4"));
        assert!(content.contains(
            "offset=\"500000/1000000s\" start=\"100000/1000000s\" duration=\"3500000/1000000s\""
        ));
        assert!(content.contains("A &amp; B"));
        assert!(content.contains("<title ref=\"basicTitle\""));
        let _ = fs::remove_file(&out);
    }
}
