use crate::error::VediaError;
use crate::model::{Asset, AssetKind, Episode, Project, Take};
use crate::timeutil::{linear_to_db, parse_fps};
use serde::Serialize;
use std::collections::HashMap;
#[cfg(test)]
use std::fs;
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

fn invalid_clip(label: &str) -> VediaError {
    VediaError::new(
        "invalid_clip",
        format!("「{label}」的素材、选用版本、音量或入出点无效，请检查后再导出。"),
    )
}

fn valid_gain(gain: f32) -> bool {
    gain.is_finite() && gain >= 0.0
}

fn gain(take: &Take) -> f32 {
    if take.muted {
        0.0
    } else {
        take.volume
    }
}

fn usable_audio(asset: &Asset, out: i64) -> bool {
    asset.has_audio && asset.kind != AssetKind::Image && out <= asset.duration_us
}

// The project may have been edited outside Vedia. Validate selected takes
// before assembly so a broken pointer cannot silently turn into a gap and
// malicious lengths cannot overflow the sequence cursor.
fn check_episode(ep: &Episode, clock: &Clock) -> Result<(), VediaError> {
    let limit = i128::from(i64::MAX) / 2;
    let mut end = 0;
    for shot in ep.scenes.iter().flat_map(|s| &s.shots) {
        let mut length = None;
        for (active, takes) in [
            (&shot.active_picture_id, &shot.picture_takes),
            (&shot.active_voice_id, &shot.voice_takes),
        ] {
            let Some(id) = active else { continue };
            let t = takes
                .iter()
                .find(|t| t.id == *id)
                .ok_or_else(|| invalid_clip(&shot.title))?;
            if t.trim_in_us < 0
                || t.trim_out_us <= t.trim_in_us
                || clock.ticks(t.trim_out_us) > limit
                || !valid_gain(t.volume)
            {
                return Err(invalid_clip(&shot.title));
            }
            length.get_or_insert((t.trim_out_us - t.trim_in_us).max(100_000));
        }
        end += clock.ticks(length.unwrap_or_else(|| shot.fallback_duration_us.max(500_000)));
        if end + clock.frame > limit {
            return Err(VediaError::new(
                "invalid_duration",
                "本集时长超出 FCPXML 时间范围。",
            ));
        }
    }
    Ok(())
}

#[derive(Default)]
struct Resources {
    names: HashMap<String, String>,
    xml: String,
}

impl Resources {
    fn register(&mut self, asset: &Asset) -> Result<&str, VediaError> {
        let next = self.names.len() + 2;
        match self.names.entry(asset.id.clone()) {
            std::collections::hash_map::Entry::Occupied(slot) => Ok(slot.into_mut()),
            std::collections::hash_map::Entry::Vacant(slot) => {
                let rid = format!("r{next}");
                let uri = path_to_file_uri(&asset.source_path).ok_or_else(|| {
                    VediaError::new(
                        "invalid_media_path",
                        format!("「{}」缺少有效的绝对路径，请先重连素材。", asset.file_name),
                    )
                })?;
                self.xml.push_str(&format!(
                    "    <asset id=\"{rid}\" name=\"{}\" start=\"0s\" duration=\"{}\" hasVideo=\"{}\" hasAudio=\"{}\">\n      <media-rep kind=\"original-media\" src=\"{}\"/>\n    </asset>\n",
                    xml_escape(&asset.file_name),
                    us_to_rational(asset.duration_us),
                    u8::from(asset.kind!=AssetKind::Audio),
                    u8::from(asset.has_audio),
                    xml_escape(&uri)
                ));
                Ok(slot.insert(rid))
            }
        }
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

/// Export the active episode as FCPXML 1.10 with original media references.
pub fn export_fcpxml(
    project: &Project,
    output_path: &Path,
) -> Result<FcpxmlExportResult, VediaError> {
    let empty = || VediaError::new("empty_episode", "当前集没有镜头，无法导出 FCPXML。");
    let ep = project.active_episode().ok_or_else(empty)?;
    let (fps_n, fps_d) = parse_fps(&project.settings.fps);
    let clock = Clock::new(fps_n, fps_d)?;
    let rate = audio_rate(project.settings.audio_sample_rate)?;
    check_episode(ep, &clock)?;
    let assembled = project.assemble_active_episode();
    let last = assembled.last().ok_or_else(empty)?;
    let nominal = last.timeline_start_us + last.duration_us;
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

    // Anchor each music clip exactly once to the parent containing its
    // absolute onset. It may span several subsequent cuts.
    let mut music = vec![Vec::new(); assembled.len()];
    for (index, clip) in ep.bgm_clips.iter().enumerate() {
        let onset = clock.ticks(clip.timeline_start_us);
        if clip.muted || onset >= total || clip.timeline_start_us >= nominal {
            continue;
        }
        if onset < 0
            || clip.trim_in_us < 0
            || clip.trim_out_us <= clip.trim_in_us
            || !valid_gain(clip.volume)
        {
            return Err(invalid_clip(&clip.label));
        }
        let parent = cuts.partition_point(|&cut| cut <= onset) - 1;
        let duration = clock.ticks(clip.duration_us(nominal)).min(total - onset);
        music[parent].push((index + 2, clip, onset - cuts[parent], duration));
    }
    let mut resources = Resources::default();
    let mut spine_xml = String::new();
    let mut clip_count = 0;
    for (index, shot) in assembled.iter().enumerate() {
        let offset = clock.time(cuts[index]);
        let duration = cuts[index + 1] - cuts[index];
        let dur = clock.time(duration);
        let name = xml_escape(&shot.title);
        let parent_start = shot.picture_take.as_ref().map_or(0, |t| t.trim_in_us);
        let parent_offset = us_to_rational(parent_start);
        let closing = if let Some(take) = &shot.picture_take {
            let asset = shot
                .picture_asset
                .as_ref()
                .filter(|a| match a.kind {
                    AssetKind::Video => take.trim_out_us <= a.duration_us,
                    AssetKind::Image => true,
                    AssetKind::Audio => false,
                })
                .ok_or_else(|| invalid_clip(&shot.title))?;
            let pref = resources.register(asset)?;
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
            spine_xml.push_str(&format!(
                "            <asset-clip ref=\"{pref}\" name=\"{name}\" offset=\"{offset}\" start=\"{parent_offset}\" duration=\"{dur}\" srcEnable=\"{enable}\"{range}>\n"));
            if asset.has_audio {
                spine_xml.push_str(&format!("              {}\n", volume(gain(take), (0, 0))));
            }
            clip_count += 1;
            "asset-clip"
        } else {
            spine_xml.push_str(&format!("            <gap name=\"{name}\" offset=\"{offset}\" start=\"0s\" duration=\"{dur}\">\n"));
            "gap"
        };
        // Connected offsets are relative to the parent's source clock.
        for &(lane, clip, local, length) in &music[index] {
            let asset = project
                .asset(&clip.asset_id)
                .filter(|a| usable_audio(a, clip.trim_out_us))
                .ok_or_else(|| invalid_clip(&clip.label))?;
            let bref = resources.register(asset)?;
            let fades = clip.fades((length / clock.per_us) as i64);
            spine_xml.push_str(&format!(
                "              <asset-clip ref=\"{bref}\" lane=\"-{lane}\" name=\"{}\" offset=\"{}\" start=\"{}\" duration=\"{}\" srcEnable=\"audio\" enabled=\"{}\">\n                {}\n              </asset-clip>\n",
                xml_escape(&clip.label),
                clock.time(clock.ticks(parent_start)+local),
                us_to_rational(clip.trim_in_us),
                clock.time(length),
                u8::from(clip.volume>0.0),
                volume(clip.volume,fades),
            ));
        }
        if let Some(take) = &shot.voice_take {
            let asset = shot
                .voice_asset
                .as_ref()
                .filter(|a| usable_audio(a, take.trim_out_us))
                .ok_or_else(|| invalid_clip(&shot.title))?;
            let vref = resources.register(asset)?;
            let length = (take.trim_out_us - take.trim_in_us).min(shot.duration_us);
            spine_xml.push_str(&format!(
                "              <asset-clip ref=\"{vref}\" lane=\"-1\" name=\"{}\" offset=\"{parent_offset}\" start=\"{}\" duration=\"{}\" srcEnable=\"audio\" enabled=\"{}\">\n                {}\n              </asset-clip>\n",
                xml_escape(&asset.file_name),
                us_to_rational(take.trim_in_us),
                clock.time(clock.ticks(length).min(duration)),
                u8::from(gain(take)>0.0),
                volume(gain(take),(0,0)),
            ));
        }
        if shot.subtitle_enabled && !shot.dialogue_text.trim().is_empty() {
            spine_xml.push_str(&format!(
                "              <title ref=\"basicTitle\" lane=\"1\" name=\"{name}\" offset=\"{parent_offset}\" duration=\"{dur}\">\n                <text><text-style>{}</text-style></text>\n              </title>\n",
                xml_escape(shot.dialogue_text.trim()),
            ));
        }
        spine_xml.push_str(&format!("            </{closing}>\n"));
    }
    let resource_xml = resources.xml;
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" frameDuration="{fps_d}/{fps_n}s" width="{}" height="{}"/>
    <effect id="basicTitle" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>
{resource_xml}  </resources>
  <library>
    <event name="{}">
      <project name="{}">
        <sequence format="r1" duration="{}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="{rate}">
          <spine>
{spine_xml}          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
"#,
        project.settings.width,
        project.settings.height,
        xml_escape(&project.name),
        xml_escape(&ep.title),
        clock.time(total),
    );

    if !output_path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("fcpxml"))
    {
        return Err(VediaError::new("invalid_output", "请选择 .fcpxml 文件。"));
    }
    crate::documents::protect_sources(project, output_path)?;
    crate::documents::write_document(output_path, xml.as_bytes())?;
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
