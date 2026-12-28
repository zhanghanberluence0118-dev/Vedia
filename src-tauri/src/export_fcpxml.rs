use crate::error::VediaError;
use crate::model::Project;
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

/// Export active episode as standard FCPXML v1.10 (compatible with DaVinci Resolve,
/// Final Cut Pro, and Premiere Pro).
pub fn export_fcpxml(
    project: &Project,
    output_path: &Path,
) -> Result<FcpxmlExportResult, VediaError> {
    let assembled = project.assemble_active_episode();
    if assembled.is_empty() {
        return Err(VediaError::new(
            "empty_episode",
            "当前集没有镜头，无法导出 FCPXML。",
        ));
    }

    let (fps_n, fps_d) = parse_fps(&project.settings.fps);
    let total_duration_us: i64 = assembled.iter().map(|s| s.duration_us).sum();
    let ep_title = project
        .active_episode()
        .map(|e| e.title.as_str())
        .unwrap_or("Episode 1");

    // Collect unique asset resource IDs
    let mut asset_ref_map: HashMap<String, String> = HashMap::new();
    let mut resource_xml = String::new();
    let mut next_res_id = 2usize;

    let mut register_asset = |asset_id: &str| -> Option<String> {
        if let Some(existing) = asset_ref_map.get(asset_id) {
            return Some(existing.clone());
        }
        let asset = project.asset(asset_id)?;
        let rid = format!("r{next_res_id}");
        next_res_id += 1;
        let uri = path_to_file_uri(&asset.source_path);
        let has_video = if asset.kind != crate::model::AssetKind::Audio {
            "1"
        } else {
            "0"
        };
        let has_audio = if asset.has_audio { "1" } else { "0" };
        resource_xml.push_str(&format!(
            "    <asset id=\"{rid}\" name=\"{}\" start=\"0s\" duration=\"{}\" hasVideo=\"{has_video}\" hasAudio=\"{has_audio}\">\n      <media-rep kind=\"original-media\" src=\"{}\"/>\n    </asset>\n",
            xml_escape(&asset.file_name),
            us_to_rational(asset.duration_us),
            xml_escape(&uri),
        ));
        asset_ref_map.insert(asset_id.to_string(), rid.clone());
        Some(rid)
    };

    for shot in &assembled {
        if let Some(a) = &shot.picture_asset {
            register_asset(&a.id);
        }
        if let Some(a) = &shot.voice_asset {
            register_asset(&a.id);
        }
    }
    if let Some(ep) = project.active_episode() {
        for bgm in &ep.bgm_clips {
            if !bgm.muted {
                register_asset(&bgm.asset_id);
            }
        }
    }

    let mut spine_xml = String::new();
    let mut clip_count = 0usize;

    for shot in &assembled {
        let offset = us_to_rational(shot.timeline_start_us);
        let dur = us_to_rational(shot.duration_us);

        // Nested attached voice/subtitle inside the primary spine clip
        // Connected clips use their parent's source time, not sequence time.
        let parent_start = shot.picture_take.as_ref().map_or(0, |t| t.trim_in_us);
        let parent_offset = us_to_rational(parent_start);
        let mut attached = String::new();
        if let Some(ep) = project.active_episode() {
            for (index, bgm) in ep.bgm_clips.iter().enumerate() {
                let local = bgm.timeline_start_us - shot.timeline_start_us;
                if bgm.muted || !(0..shot.duration_us).contains(&local) {
                    continue;
                }
                let dur = (bgm.trim_out_us - bgm.trim_in_us)
                    .min(total_duration_us - bgm.timeline_start_us);
                if dur <= 0 {
                    continue;
                }
                if let Some(bref) = asset_ref_map.get(&bgm.asset_id) {
                    let db = linear_to_db(bgm.volume);
                    attached.push_str(&format!(
                        "          <asset-clip ref=\"{bref}\" lane=\"-{}\" name=\"{}\" offset=\"{}\" start=\"{}\" duration=\"{}\">\n            <adjust-volume amount=\"{db:.2}dB\"/>\n          </asset-clip>\n",
                        index + 2,
                        xml_escape(&bgm.label),
                        us_to_rational(parent_start + local),
                        us_to_rational(bgm.trim_in_us),
                        us_to_rational(dur),
                    ));
                }
            }
        }
        if let (Some(vtake), Some(vasset)) = (&shot.voice_take, &shot.voice_asset) {
            if let Some(vref) = asset_ref_map.get(&vasset.id) {
                let source_limit = ((shot.duration_us as f64) * shot.speed).round() as i64;
                let vdur = (vtake.trim_out_us - vtake.trim_in_us)
                    .max(100_000)
                    .min(source_limit);
                let voice_timeline = ((vdur as f64) / shot.speed).round() as i64;
                let db = linear_to_db(vtake.volume);
                attached.push_str(&format!(
                    "          <asset-clip ref=\"{vref}\" lane=\"-1\" name=\"{}\" offset=\"{}\" start=\"{}\" duration=\"{}\">\n            <adjust-volume amount=\"{db:.2}dB\"/>\n          </asset-clip>\n",
                    xml_escape(&vasset.file_name),
                    parent_offset,
                    us_to_rational(vtake.trim_in_us),
                    us_to_rational(voice_timeline),
                ));
            }
        }
        if shot.subtitle_enabled && !shot.dialogue_text.trim().is_empty() {
            attached.push_str(&format!(
                "          <title ref=\"basicTitle\" lane=\"1\" name=\"{}\" offset=\"{parent_offset}\" duration=\"{dur}\">\n            <text><text-style>{}</text-style></text>\n          </title>\n",
                xml_escape(&shot.title),
                xml_escape(shot.dialogue_text.trim()),
            ));
        }

        if let (Some(take), Some(asset)) = (&shot.picture_take, &shot.picture_asset) {
            if let Some(pref) = asset_ref_map.get(&asset.id) {
                let db = linear_to_db(take.volume);
                let source_duration = (take.trim_out_us - take.trim_in_us).max(100_000);
                let time_map = if (shot.speed - 1.0).abs() > 0.001 {
                    format!(
                        "          <timeMap>\n            <timept time=\"0s\" value=\"{}\" interp=\"linear\"/>\n            <timept time=\"{dur}\" value=\"{}\" interp=\"linear\"/>\n          </timeMap>\n",
                        us_to_rational(take.trim_in_us),
                        us_to_rational(take.trim_in_us + source_duration),
                    )
                } else {
                    String::new()
                };
                spine_xml.push_str(&format!(
                    "        <asset-clip ref=\"{pref}\" name=\"{}\" offset=\"{offset}\" start=\"{}\" duration=\"{dur}\">\n          <adjust-volume amount=\"{db:.2}dB\"/>\n{time_map}{attached}        </asset-clip>\n",
                    xml_escape(&shot.title),
                    us_to_rational(take.trim_in_us),
                ));
                clip_count += 1;
                continue;
            }
        }
        spine_xml.push_str(&format!(
            "        <gap name=\"{}\" offset=\"{offset}\" duration=\"{dur}\">\n{attached}        </gap>\n",
            xml_escape(&shot.title),
        ));
    }

    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" name="FFVideoFormat{}x{}p{}" frameDuration="{fps_d}/{fps_n}s" width="{}" height="{}"/>
    <effect id="basicTitle" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>
{resource_xml}  </resources>
  <library>
    <event name="{}">
      <project name="{}">
        <sequence format="r1" duration="{}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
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
        fps_n,
        project.settings.width,
        project.settings.height,
        xml_escape(&project.name),
        xml_escape(ep_title),
        us_to_rational(total_duration_us),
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

fn path_to_file_uri(path: &str) -> String {
    let encoded: String = path
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect();
    if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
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
