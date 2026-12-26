use std::{fs, path::PathBuf, process::Command};
use vedia_lib::{
    documents::export_document,
    media::{export_mp4, mp4_filter_complex, resolve_binary},
    model::{Project, Shot, ShotTransition, TransitionKind},
    project_io::{load_project_file, save_project_file},
    subtitles::{apply_srt_to_project, parse_srt},
    timeutil::new_id,
    transitions::{place_on_timeline, timeline_duration},
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn v2_without_new_fields() -> String {
    r#"{
      "schema_version": 2,
      "id": "p1",
      "name": "旧工程",
      "created_at": "2026-01-01T00:00:00Z",
      "updated_at": "2026-01-01T00:00:00Z",
      "settings": {
        "width": 1080,
        "height": 1920,
        "aspect": "9:16",
        "fps": "25/1",
        "audio_sample_rate": 48000
      },
      "assets": [],
      "episodes": [{
        "id": "e1",
        "number": 1,
        "title": "第 1 集",
        "scenes": [{
          "id": "s1",
          "number": 1,
          "title": "第 1 场",
          "shots": [{
            "id": "sh1",
            "number": 1,
            "title": "镜头 1",
            "picture_description": "",
            "dialogue_text": "旧台词",
            "picture_takes": [],
            "active_picture_id": null,
            "voice_takes": [],
            "active_voice_id": null
          }]
        }],
        "bgm_clips": []
      }],
      "active_episode_id": "e1"
    }"#
    .into()
}

#[test]
fn v2_projects_without_new_fields_keep_hard_cuts_and_round_trip() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-v2-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let path = tmp.0.join("旧工程.vedia.json");
    fs::write(&path, v2_without_new_fields()).unwrap();
    let mut project = load_project_file(&path).unwrap();
    assert_eq!(project.schema_version, 2);
    assert!(!project.settings.burn_subtitles);
    assert!(!project.settings.safe_frame_enabled);
    assert_eq!(project.settings.safe_frame_mode, "auto");
    assert_eq!(project.settings.subtitle_style.preset, "classic");
    assert!(project.episodes[0].scenes[0].shots[0].transition_out.is_cut());
    let assembled = project.assemble_active_episode();
    assert_eq!(assembled[0].timeline_start_us, 0);
    assert_eq!(assembled[0].duration_us, 3_000_000);
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::Crossfade,
        duration_us: 400_000,
    };
    project.episodes[0].scenes[0].shots.push(Shot::new(2, "镜头 2"));
    project.settings.burn_subtitles = true;
    project.settings.safe_frame_enabled = true;
    save_project_file(&path, &mut project).unwrap();
    let loaded = load_project_file(&path).unwrap();
    assert!(loaded.settings.burn_subtitles);
    assert!(loaded.settings.safe_frame_enabled);
    assert_eq!(
        loaded.episodes[0].scenes[0].shots[0].transition_out.kind,
        TransitionKind::Crossfade
    );
}

#[test]
fn oversized_crossfade_is_clamped_before_export() {
    let mut project = Project::new("夹紧", "16:9", "25/1");
    project.episodes[0].scenes[0].shots[0].fallback_duration_us = 800_000;
    project.episodes[0].scenes[0].shots.push(Shot::new(2, "镜头 2"));
    project.episodes[0].scenes[0].shots[1].fallback_duration_us = 800_000;
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::Crossfade,
        duration_us: 5_000_000,
    };
    project.normalize();
    let fade = project.episodes[0].scenes[0].shots[0]
        .transition_out
        .duration_us;
    assert!(fade <= 700_000);
    let mut assembled = project.assemble_active_episode();
    place_on_timeline(&mut assembled);
    assert_eq!(
        assembled[1].timeline_start_us,
        assembled[0].duration_us - fade
    );
    assert_eq!(
        timeline_duration(&assembled),
        assembled[0].duration_us + assembled[1].duration_us - fade
    );
}

#[test]
fn filter_graph_uses_crossfade_and_keeps_audio_chain() {
    let mut project = Project::new("滤镜", "16:9", "25/1");
    project.episodes[0].scenes[0].shots.push(Shot::new(2, "镜头 2"));
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::Crossfade,
        duration_us: 400_000,
    };
    let graph = mp4_filter_complex(&project).unwrap();
    assert!(graph.contains("xfade=transition=fade"));
    assert!(graph.contains("acrossfade="));
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::FadeBlack,
        duration_us: 300_000,
    };
    let fade = mp4_filter_complex(&project).unwrap();
    assert!(fade.contains("fade=t=out"));
    assert!(fade.contains("afade=t=out"));
}

#[test]
fn srt_round_trip_stays_plain_text() {
    let mut project = Project::new("字幕", "9:16", "25/1");
    project.episodes[0].scenes[0].shots[0].dialogue_text = "开场白".into();
    project.episodes[0].scenes[0].shots[0].subtitle_enabled = true;
    project.episodes[0].scenes[0].shots.push(Shot::new(2, "镜头 2"));
    project.episodes[0].scenes[0].shots[1].dialogue_text = "第二句".into();
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-srt-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let path = tmp.0.join("对白.srt");
    export_document(&project, &path, "srt").unwrap();
    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains("00:00:00,000 --> 00:00:03,000"));
    assert!(!raw.contains("classic"));
    let cues = parse_srt(&raw).unwrap();
    assert_eq!(cues.len(), 2);
    project.episodes[0].scenes[0].shots[0].dialogue_text.clear();
    apply_srt_to_project(&mut project, &raw).unwrap();
    assert_eq!(
        project.episodes[0].scenes[0].shots[0].dialogue_text,
        "开场白"
    );
}

#[test]
fn crossfade_export_shortens_duration_and_keeps_av_lock() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-xfade-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = Project::new("叠化", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    project.episodes[0].scenes[0].shots = (1..=2)
        .map(|i| {
            let mut shot = Shot::new(i, format!("镜头 {i}"));
            shot.fallback_duration_us = 1_000_000;
            shot.dialogue_text = shot.title.clone();
            shot
        })
        .collect();
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::Crossfade,
        duration_us: 400_000,
    };
    let out = tmp.0.join("叠化.mp4");
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, 1_600_000);
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    let streams = info["streams"].as_array().unwrap();
    let video = streams[0]["duration"].as_str().unwrap().parse::<f64>().unwrap();
    let audio = streams[1]["duration"].as_str().unwrap().parse::<f64>().unwrap();
    assert!((video - 1.6).abs() < 0.08, "{video}");
    assert!((audio - 1.6).abs() < 0.08, "{audio}");
    let srt = fs::read_to_string(result.srt_path.unwrap()).unwrap();
    assert!(srt.contains("00:00:00,600 --> 00:00:01,600\n镜头 2"));
}

#[test]
fn crossfade_keeps_av_lock_with_mixed_and_silent_audio() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-mix-xfade-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let ffmpeg = resolve_binary("ffmpeg").unwrap();
    let video = tmp.0.join("有声.mp4");
    let tone = tmp.0.join("配音.wav");
    for (src, path, extra) in [
        ("testsrc2=s=320x180:d=2:r=25", &video, vec!["-c:v", "mpeg4", "-an"]),
        ("sine=f=440:d=2:r=48000", &tone, vec![]),
    ] {
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(["-v", "error", "-f", "lavfi", "-i", src]);
        cmd.args(extra);
        assert!(cmd.arg(path).status().unwrap().success());
    }
    let picture = vedia_lib::media::probe_asset(&video, &tmp.0).unwrap();
    let audio = vedia_lib::media::probe_asset(&tone, &tmp.0).unwrap();
    let mut project = Project::new("混合音", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    let take = |id: &str| vedia_lib::model::Take {
        id: new_id(),
        asset_id: id.into(),
        label: "v1".into(),
        trim_in_us: 0,
        trim_out_us: 1_000_000,
        volume: 1.0,
        rating: vedia_lib::model::TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
    };
    project.episodes[0].scenes[0].shots = vec![Shot::new(1, "有配音"), Shot::new(2, "静音")];
    let voice = take(&audio.id);
    project.episodes[0].scenes[0].shots[0].active_voice_id = Some(voice.id.clone());
    project.episodes[0].scenes[0].shots[0].voice_takes.push(voice);
    let pic = take(&picture.id);
    project.episodes[0].scenes[0].shots[1].active_picture_id = Some(pic.id.clone());
    project.episodes[0].scenes[0].shots[1].picture_takes.push(pic);
    project.episodes[0].scenes[0].shots[0].fallback_duration_us = 1_000_000;
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::Crossfade,
        duration_us: 300_000,
    };
    project.assets = vec![picture, audio];
    let out = tmp.0.join("混合.mp4");
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, 1_700_000);
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    let streams = info["streams"].as_array().unwrap();
    let video_dur = streams[0]["duration"].as_str().unwrap().parse::<f64>().unwrap();
    let audio_dur = streams[1]["duration"].as_str().unwrap().parse::<f64>().unwrap();
    assert!((video_dur - 1.7).abs() < 0.08, "{video_dur}");
    assert!((audio_dur - 1.7).abs() < 0.08, "{audio_dur}");
}

#[test]
fn fade_black_keeps_duration_with_silent_and_voiced_shots() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-fade-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = Project::new("黑场", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    project.episodes[0].scenes[0].shots = (1..=2)
        .map(|i| {
            let mut shot = Shot::new(i, format!("镜头 {i}"));
            shot.fallback_duration_us = 1_000_000;
            shot
        })
        .collect();
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::FadeBlack,
        duration_us: 300_000,
    };
    let out = tmp.0.join("黑场.mp4");
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, 2_000_000);
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    assert_eq!(info["streams"][0]["nb_frames"], "50");
}

#[test]
fn burned_subtitles_do_not_change_sidecar_srt_contract() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-burn-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = Project::new("烧录", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    project.settings.burn_subtitles = true;
    project.episodes[0].scenes[0].shots[0].fallback_duration_us = 1_000_000;
    project.episodes[0].scenes[0].shots[0].dialogue_text = "Burned line".into();
    project.episodes[0].scenes[0].shots[0].subtitle_enabled = true;
    let out = tmp.0.join("烧录.mp4");
    let result = export_mp4(&project, &out).unwrap();
    let srt = fs::read_to_string(result.srt_path.unwrap()).unwrap();
    assert!(srt.contains("Burned line"));
    assert!(out.is_file());
    let leftovers: Vec<_> = fs::read_dir(&tmp.0)
        .unwrap()
        .flatten()
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            name.contains(".ass") || name.contains("-sub")
        })
        .collect();
    assert!(leftovers.is_empty());
}

#[test]
fn overlay_burn_works_without_libass_filter() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-overlay-burn-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = Project::new("图层烧录", "16:9", "25/1");
    project.episodes[0].scenes[0].shots[0].dialogue_text = "Overlay line".into();
    project.episodes[0].scenes[0].shots[0].subtitle_enabled = true;
    let overlays = vedia_lib::subtitles::write_subtitle_overlays(
        &tmp.0,
        &project.assemble_active_episode(),
        &project.settings.subtitle_style,
        320,
        180,
    )
    .unwrap();
    let ffmpeg = resolve_binary("ffmpeg").unwrap();
    let out = tmp.0.join("图层.mp4");
    let status = Command::new(ffmpeg)
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=320x180:d=1:r=25",
            "-i",
        ])
        .arg(&overlays[0].path)
        .args([
            "-filter_complex",
            "[0:v][1:v]overlay=0:0",
            "-frames:v",
            "5",
            "-c:v",
            "mpeg4",
        ])
        .arg(&out)
        .status()
        .unwrap();
    assert!(status.success());
    assert!(out.is_file());
}
