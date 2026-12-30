use serde_json::{json, Value};
use std::{fs, path::PathBuf, process::Command};
use vedia_lib::{
    export_fcpxml::export_fcpxml,
    export_jianying::export_jianying_draft,
    media::{export_mp4, probe_asset, resolve_binary},
    model::{BgmClip, Project, Take},
    timeutil::new_id,
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn legacy_take() -> Take {
    serde_json::from_value(json!({
        "id":"picture", "asset_id":"media", "label":"原声",
        "trim_in_us":0, "trim_out_us":3_000_000, "created_at":""
    }))
    .unwrap()
}

fn legacy_music() -> BgmClip {
    serde_json::from_value(json!({
        "id":"bgm", "asset_id":"media", "label":"片尾",
        "timeline_start_us":1_500_000, "trim_in_us":500_000, "trim_out_us":3_000_000
    }))
    .unwrap()
}

#[test]
fn legacy_mix_defaults_and_shortened_ramps() {
    let take = legacy_take();
    assert!(!take.muted);
    assert_eq!(take.volume, 1.0);
    let mut bgm = legacy_music();
    assert_eq!(bgm.volume, 0.25);
    assert_eq!(bgm.fades(3_000_000), (0, 0));
    assert_eq!(bgm.duration_us(1_000_000), 0);
    assert_eq!(bgm.duration_us(3_000_000), 1_500_000);
    bgm.fade_in_us = 1_000_000;
    bgm.fade_out_us = 2_000_000;
    assert_eq!(bgm.fades(1_500_000), (500_000, 1_000_000));
    assert_eq!(bgm.fades(3_000_000), (1_000_000, 2_000_000));
    bgm.fade_out_us = -1;
    assert_eq!(bgm.fades(500_000), (500_000, 0));
}

#[test]
fn exported_audio_has_silent_takes_and_linear_fades_at_the_clipped_end() {
    let tmp = Temp(std::env::temp_dir().join(format!("Vedia music {}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let ffmpeg = resolve_binary("ffmpeg").unwrap();
    let input = tmp.0.join("视频原声.mkv");
    assert!(Command::new(&ffmpeg)
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=160x90:d=3:r=25",
            "-f",
            "lavfi",
            "-i",
            "sine=f=500:d=3:r=48000",
            "-c:v",
            "mpeg4",
            "-c:a",
            "pcm_s16le"
        ])
        .arg(&input)
        .status()
        .unwrap()
        .success());
    let mut project = Project::new("混音", "16:9", "25/1");
    project.settings.width = 160;
    project.settings.height = 90;
    let mut asset = probe_asset(&input, &tmp.0).unwrap();
    asset.id = "media".into();
    assert!(asset.has_audio);
    project.assets.push(asset);
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    let mut picture = legacy_take();
    picture.muted = true;
    let mut voice = picture.clone();
    voice.id = "voice".into();
    voice.volume = 2.0;
    shot.active_picture_id = Some(picture.id.clone());
    shot.active_voice_id = Some(voice.id.clone());
    shot.picture_takes.push(picture);
    shot.voice_takes.push(voice);
    let mut bgm = legacy_music();
    bgm.volume = 1.0;
    bgm.fade_in_us = 1_000_000;
    bgm.fade_out_us = 1_000_000;
    project.episodes[0].bgm_clips.push(bgm);

    let draft = export_jianying_draft(&project, &tmp.0).unwrap();
    let content = PathBuf::from(draft.draft_dir).join("draft_content.json");
    let draft: Value = serde_json::from_slice(&fs::read(content).unwrap()).unwrap();
    for i in 0..=1 {
        assert_eq!(draft["tracks"][i]["segments"][0]["volume"], 0.0);
    }
    let fade = &draft["materials"]["audio_fades"][0];
    assert_eq!(fade["fade_in_duration"], 750_000);
    assert_eq!(fade["fade_out_duration"], 750_000);
    assert_eq!(
        draft["tracks"][2]["segments"][0]["extra_material_refs"][0],
        fade["id"]
    );
    let xml = tmp.0.join("timeline.fcpxml");
    export_fcpxml(&project, &xml).unwrap();
    let xml = fs::read_to_string(xml).unwrap();
    assert_eq!(xml.matches("-96.00dB").count(), 2);
    assert!(xml.contains(r#"<fadeIn type="linear" duration="750000/1000000s"/>"#));
    assert!(xml.contains(r#"<fadeOut type="linear" duration="750000/1000000s"/>"#));

    let out = tmp.0.join("混音.mp4");
    export_mp4(&project, &out).unwrap();
    let result = Command::new(&ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(&out)
        .args(["-map", "0:a", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"])
        .output()
        .unwrap();
    assert!(result.status.success());
    let samples: Vec<f64> = result
        .stdout
        .chunks_exact(2)
        .map(|v| f64::from(i16::from_le_bytes([v[0], v[1]]).unsigned_abs()))
        .collect();
    assert!(samples.len() >= 23600);
    assert!(samples[300..11600].iter().all(|&v| v < 50.0));
    // Average over 40 ms to avoid depending on a particular sine phase.
    let mean = |millis: usize| {
        let center = millis * 8;
        samples[center - 160..center + 160].iter().sum::<f64>() / 320.0
    };
    let peak = mean(2250);
    assert!(peak > 1000.0);
    for (ms, ratio) in [(1575, 0.1), (1875, 0.5), (2625, 0.5), (2925, 0.1)] {
        let value = mean(ms) / peak;
        assert!((value - ratio).abs() < 0.07, "{ms}ms: {value}");
    }
}
