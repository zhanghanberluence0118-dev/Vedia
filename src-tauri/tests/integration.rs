use std::{fs, path::PathBuf, process::Command};
use vedia_lib::{
    media::{export_mp4, mp4_filter_complex, probe_asset, resolve_binary},
    model::{
        BgmClip, Project, Shot, ShotTransition, Take, TakeRating, TransitionKind,
    },
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
    transitions::timeline_duration,
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn take(asset_id: &str, end: i64) -> Take {
    Take {
        id: new_id(),
        asset_id: asset_id.into(),
        label: "v1".into(),
        trim_in_us: 0,
        trim_out_us: end,
        volume: 1.0,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
    }
}

fn media(tmp: &Temp, name: &str, args: &[&str]) -> PathBuf {
    let ffmpeg = resolve_binary("ffmpeg").expect("requires FFmpeg on PATH");
    let path = tmp.0.join(name);
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-v", "error"]);
    cmd.args(args);
    cmd.arg(&path);
    assert!(cmd.status().unwrap().success(), "failed to write {name}");
    path
}

fn two_shot_project(tmp: &Temp) -> Project {
    let voice = media(
        tmp,
        "voice.wav",
        &["-f", "lavfi", "-i", "sine=f=880:d=2:r=48000"],
    );
    let bgm = media(
        tmp,
        "bgm.wav",
        &["-f", "lavfi", "-i", "sine=f=220:d=4:r=48000"],
    );
    let still = media(
        tmp,
        "picture.png",
        &[
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=320x180:d=1",
            "-frames:v",
            "1",
            "-update",
            "1",
        ],
    );
    let voice_asset = probe_asset(&voice, &tmp.0).unwrap();
    let bgm_asset = probe_asset(&bgm, &tmp.0).unwrap();
    let picture = probe_asset(&still, &tmp.0).unwrap();

    let mut project = Project::new("综合导出", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    project.settings.audio_fade_ms = 20;
    project.settings.burn_subtitles = true;
    project.episodes[0].scenes[0].shots[0].dialogue_text = "第一句".into();
    project.episodes[0].scenes[0].shots[0].subtitle_enabled = true;
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition {
        kind: TransitionKind::Crossfade,
        duration_us: 400_000,
    };
    let picture_take = take(&picture.id, 2_000_000);
    project.episodes[0].scenes[0].shots[0].active_picture_id = Some(picture_take.id.clone());
    project.episodes[0].scenes[0].shots[0]
        .picture_takes
        .push(picture_take);
    let voice_take = take(&voice_asset.id, 1_200_000);
    project.episodes[0].scenes[0].shots[0].active_voice_id = Some(voice_take.id.clone());
    project.episodes[0].scenes[0].shots[0]
        .voice_takes
        .push(voice_take);

    let mut second = Shot::new(2, "镜头 2");
    second.dialogue_text = "第二句".into();
    second.fallback_duration_us = 2_000_000;
    let picture_take = take(&picture.id, 2_000_000);
    second.active_picture_id = Some(picture_take.id.clone());
    second.picture_takes.push(picture_take);
    project.episodes[0].scenes[0].shots.push(second);

    project.episodes[0].bgm_clips.push(BgmClip {
        id: new_id(),
        asset_id: bgm_asset.id.clone(),
        label: "配乐".into(),
        timeline_start_us: 0,
        trim_in_us: 0,
        trim_out_us: 4_000_000,
        volume: 0.4,
        muted: false,
    });
    project.assets = vec![voice_asset, bgm_asset, picture];
    project.episodes[0].audio_mix.voice_loudness_enabled = true;
    project.episodes[0].audio_mix.voice_loudness_target_lufs = -16.0;
    project.episodes[0].audio_mix.bgm_ducking_enabled = true;
    project.episodes[0].audio_mix.bgm_ducking_db = -12.0;
    project
}

#[test]
fn old_v2_json_defaults_every_new_field_and_omits_local_cache() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-int-compat-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let path = tmp.0.join("旧工程.vedia.json");
    fs::write(
        &path,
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
        }"#,
    )
    .unwrap();
    let mut project = load_project_file(&path).unwrap();
    assert_eq!(project.settings.audio_fade_ms, 20);
    assert!(!project.settings.burn_subtitles);
    assert!(!project.settings.safe_frame_enabled);
    assert_eq!(project.settings.subtitle_style.preset, "classic");
    assert!(project.episodes[0].scenes[0].shots[0].transition_out.is_cut());
    assert!(!project.episodes[0].audio_mix.voice_loudness_enabled);
    assert!(!project.episodes[0].audio_mix.bgm_ducking_enabled);
    assert!(!project.episodes[0].audio_mix.voice.muted);
    save_project_file(&path, &mut project).unwrap();
    let saved = fs::read_to_string(&path).unwrap();
    assert!(!saved.contains("preview"));
    assert!(!saved.contains("peaks_path"));
    assert!(!saved.contains("peaks"));
    assert!(!saved.contains("lufs.json"));
    assert!(!saved.contains("vedia-recent"));
}

#[test]
fn combined_export_keeps_transitions_mix_fades_and_burn_in_one_graph() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-int-on-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let project = two_shot_project(&tmp);
    let assembled = project.assemble_active_episode();
    let expected = timeline_duration(&assembled);
    assert_eq!(expected, 3_600_000);

    let graph = mp4_filter_complex(&project).unwrap();
    assert!(graph.contains("xfade=transition=fade"), "{graph}");
    assert!(graph.contains("acrossfade="), "{graph}");
    assert!(graph.contains("loudnorm=I=-16.0"), "{graph}");
    assert!(graph.contains("eval=frame"), "{graph}");
    assert!(graph.contains("afade=t=in"), "{graph}");
    assert!(graph.contains("[av0]"), "{graph}");
    assert!(graph.contains("[ab0]") || graph.contains("[abd0]"), "{graph}");
    assert!(
        graph.contains("subtitles=") || graph.contains("overlay="),
        "{graph}"
    );

    let out = tmp.0.join("综合.mp4");
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, expected);
    assert!(out.is_file());
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    let streams = info["streams"].as_array().unwrap();
    assert!(streams.iter().any(|s| s["codec_type"] == "video"));
    assert!(streams.iter().any(|s| s["codec_type"] == "audio"));
}

#[test]
fn combined_export_can_disable_mix_burn_and_solo_voice() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-int-off-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = two_shot_project(&tmp);
    project.settings.burn_subtitles = false;
    project.settings.audio_fade_ms = 0;
    project.episodes[0].audio_mix.voice_loudness_enabled = false;
    project.episodes[0].audio_mix.bgm_ducking_enabled = false;
    project.episodes[0].audio_mix.voice.solo = true;
    project.episodes[0].scenes[0].shots[0].transition_out = ShotTransition::default();

    let graph = mp4_filter_complex(&project).unwrap();
    assert!(!graph.contains("loudnorm="), "{graph}");
    assert!(!graph.contains("eval=frame"), "{graph}");
    assert!(!graph.contains("afade=t=in"), "{graph}");
    assert!(!graph.contains("xfade="), "{graph}");
    assert!(graph.contains("[av0]"), "{graph}");
    assert!(!graph.contains("[ab0]"), "{graph}");
    assert!(!graph.contains("[abd0]"), "{graph}");
    assert!(!graph.contains("subtitles="), "{graph}");
    assert!(!graph.contains("overlay="), "{graph}");

    let out = tmp.0.join("关闭综合.mp4");
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, 4_000_000);
    assert!(out.is_file());
}
