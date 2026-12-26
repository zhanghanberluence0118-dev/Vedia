use std::{fs, path::PathBuf, process::Command};
use vedia_lib::{
    media::{export_mp4, mp4_filter_complex, probe_asset, resolve_binary},
    model::{AudioMix, BgmClip, Project, Take, TakeRating, TrackMix},
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn take(id: &str, end: i64) -> Take {
    Take {
        id: new_id(),
        asset_id: id.into(),
        label: "v1".into(),
        trim_in_us: 0,
        trim_out_us: end,
        volume: 1.0,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
    }
}

#[test]
fn old_v2_projects_load_with_mix_defaults() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-mix-compat-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let file = tmp.0.join("旧工程.vedia.json");
    let mut project = Project::new("兼容", "9:16", "25/1");
    save_project_file(&file, &mut project).unwrap();
    let mut json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
    json["episodes"][0]
        .as_object_mut()
        .unwrap()
        .remove("audio_mix");
    fs::write(&file, serde_json::to_vec_pretty(&json).unwrap()).unwrap();
    let loaded = load_project_file(&file).unwrap();
    assert_eq!(loaded.schema_version, 2);
    assert_eq!(loaded.episodes[0].audio_mix, AudioMix::default());
    assert!(!loaded.episodes[0].audio_mix.voice_loudness_enabled);
    assert!(!loaded.episodes[0].audio_mix.bgm_ducking_enabled);
    assert!(!loaded.episodes[0].audio_mix.voice.muted);
}

#[test]
fn mix_settings_round_trip_in_v2_json() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-mix-roundtrip-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let file = tmp.0.join("混音.vedia.json");
    let mut project = Project::new("混音", "16:9", "25/1");
    project.episodes[0].audio_mix.voice_loudness_enabled = true;
    project.episodes[0].audio_mix.voice_loudness_target_lufs = -14.0;
    project.episodes[0].audio_mix.bgm_ducking_enabled = true;
    project.episodes[0].audio_mix.bgm_ducking_db = -9.0;
    project.episodes[0].audio_mix.voice.solo = true;
    project.episodes[0].audio_mix.bgm.muted = true;
    save_project_file(&file, &mut project).unwrap();
    let loaded = load_project_file(&file).unwrap();
    assert!(loaded.episodes[0].audio_mix.voice_loudness_enabled);
    assert_eq!(
        loaded.episodes[0].audio_mix.voice_loudness_target_lufs,
        -14.0
    );
    assert!(loaded.episodes[0].audio_mix.bgm_ducking_enabled);
    assert_eq!(loaded.episodes[0].audio_mix.bgm_ducking_db, -9.0);
    assert!(loaded.episodes[0].audio_mix.voice.solo);
    assert!(loaded.episodes[0].audio_mix.bgm.muted);
}

fn sine_project(tmp: &Temp, voice_hz: u32, bgm_hz: u32) -> Project {
    let ffmpeg = resolve_binary("ffmpeg").expect("requires FFmpeg on PATH");
    let voice = tmp.0.join("voice.wav");
    let bgm = tmp.0.join("bgm.wav");
    let still = tmp.0.join("picture.png");
    for (path, hz) in [(&voice, voice_hz), (&bgm, bgm_hz)] {
        assert!(Command::new(&ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                &format!("sine=f={hz}:d=2:r=48000"),
            ])
            .arg(path)
            .status()
            .unwrap()
            .success());
    }
    assert!(Command::new(&ffmpeg)
        .args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=320x180:d=1",
            "-frames:v",
            "1",
            "-update",
            "1",
        ])
        .arg(&still)
        .status()
        .unwrap()
        .success());
    let voice_asset = probe_asset(&voice, &tmp.0).unwrap();
    let bgm_asset = probe_asset(&bgm, &tmp.0).unwrap();
    let picture = probe_asset(&still, &tmp.0).unwrap();
    assert!(voice_asset
        .peaks_path
        .as_ref()
        .is_some_and(|p| PathBuf::from(p).is_file()));
    let mut project = Project::new("混音导出", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    let picture_take = take(&picture.id, 2_000_000);
    shot.active_picture_id = Some(picture_take.id.clone());
    shot.picture_takes.push(picture_take);
    let voice_take = take(&voice_asset.id, 1_000_000);
    shot.active_voice_id = Some(voice_take.id.clone());
    shot.voice_takes.push(voice_take);
    project.episodes[0].bgm_clips.push(BgmClip {
        id: new_id(),
        asset_id: bgm_asset.id.clone(),
        label: "配乐".into(),
        timeline_start_us: 0,
        trim_in_us: 0,
        trim_out_us: 2_000_000,
        volume: 0.5,
        muted: false,
    });
    project.assets = vec![voice_asset, bgm_asset, picture];
    project
}

fn decode_mono(path: &PathBuf) -> Vec<i16> {
    decode_filtered(path, None)
}

fn decode_filtered(path: &PathBuf, filter: Option<&str>) -> Vec<i16> {
    let ffmpeg = resolve_binary("ffmpeg").unwrap();
    let mut cmd = Command::new(ffmpeg);
    cmd.args(["-v", "error", "-i"]).arg(path);
    if let Some(filter) = filter {
        cmd.args(["-af", filter]);
    }
    let decoded = cmd
        .args(["-map", "0:a", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"])
        .output()
        .unwrap();
    assert!(decoded.status.success());
    decoded
        .stdout
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect()
}

fn rms(samples: &[i16]) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f64 = samples.iter().map(|s| (*s as f64) * (*s as f64)).sum();
    (sum / samples.len() as f64).sqrt()
}

fn band_rms(samples: &[i16], start: usize, end: usize) -> f64 {
    rms(&samples[start.min(samples.len())..end.min(samples.len())])
}

#[test]
fn export_filters_include_loudnorm_ducking_and_solo() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-mix-filter-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = sine_project(&tmp, 880, 220);
    project.episodes[0].audio_mix.voice_loudness_enabled = true;
    project.episodes[0].audio_mix.voice_loudness_target_lufs = -16.0;
    project.episodes[0].audio_mix.bgm_ducking_enabled = true;
    let filter = mp4_filter_complex(&project).unwrap();
    assert!(filter.contains("loudnorm=I=-16.0"), "{filter}");
    assert!(filter.contains("eval=frame"), "{filter}");
    project.episodes[0].audio_mix.voice.solo = true;
    let solo = mp4_filter_complex(&project).unwrap();
    assert!(solo.contains("[av0]"), "{solo}");
    assert!(!solo.contains("[ab0]"), "{solo}");
    project.episodes[0].audio_mix.voice.solo = false;
    project.episodes[0].audio_mix.voice.muted = true;
    let muted = mp4_filter_complex(&project).unwrap();
    assert!(!muted.contains("[av0]"), "{muted}");
    assert!(muted.contains("[ab0]"), "{muted}");
}

#[test]
fn loudness_ducking_and_solo_change_exported_audio() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-mix-render-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = sine_project(&tmp, 880, 220);

    let quiet = tmp.0.join("plain.mp4");
    export_mp4(&project, &quiet).unwrap();
    let plain = decode_mono(&quiet);

    project.episodes[0].audio_mix.voice_loudness_enabled = true;
    project.episodes[0].audio_mix.voice_loudness_target_lufs = -16.0;
    let loud_path = tmp.0.join("loud.mp4");
    export_mp4(&project, &loud_path).unwrap();
    let loud = decode_mono(&loud_path);
    assert!(
        (band_rms(&loud, 800, 4000) - band_rms(&plain, 800, 4000)).abs() > 50.0
            || band_rms(&loud, 800, 4000) > 200.0,
        "loudness {} vs {}",
        band_rms(&loud, 800, 4000),
        band_rms(&plain, 800, 4000)
    );

    project.episodes[0].audio_mix.voice_loudness_enabled = false;
    project.episodes[0].audio_mix.bgm_ducking_enabled = true;
    project.episodes[0].audio_mix.bgm_ducking_db = -18.0;
    let duck_path = tmp.0.join("duck.mp4");
    export_mp4(&project, &duck_path).unwrap();
    let ducked = decode_mono(&duck_path);
    let ducked_bgm = decode_filtered(&duck_path, Some("bandpass=f=220:width_type=h:w=40"));
    let plain_bgm = decode_filtered(&quiet, Some("bandpass=f=220:width_type=h:w=40"));
    assert!(
        band_rms(&ducked_bgm, 1600, 5600) < band_rms(&plain_bgm, 1600, 5600) * 0.45,
        "ducking should lower bgm while voice is present: {} vs {}",
        band_rms(&ducked_bgm, 1600, 5600),
        band_rms(&plain_bgm, 1600, 5600)
    );
    let after_voice = band_rms(&ducked, 9600, 14000);
    let plain_after = band_rms(&plain, 9600, 14000);
    assert!(
        after_voice > 200.0,
        "bgm tail should remain audible after ducking, got {after_voice}"
    );
    assert!(
        (after_voice - plain_after).abs() / plain_after.max(1.0) < 0.35,
        "tail should stay near unducked bgm: {after_voice} vs {plain_after}"
    );

    project.episodes[0].audio_mix.bgm_ducking_enabled = false;
    project.episodes[0].audio_mix.voice = TrackMix {
        muted: false,
        solo: true,
    };
    let solo_path = tmp.0.join("solo.mp4");
    export_mp4(&project, &solo_path).unwrap();
    let solo = decode_mono(&solo_path);
    assert!(band_rms(&solo, 1600, 5600) > 200.0);
    assert!(
        band_rms(&solo, 9600, 14000) < 80.0,
        "solo voice should silence bgm tail, got {}",
        band_rms(&solo, 9600, 14000)
    );

    project.episodes[0].audio_mix.voice = TrackMix {
        muted: true,
        solo: true,
    };
    project.episodes[0].audio_mix.bgm = TrackMix {
        muted: false,
        solo: false,
    };
    let mute_path = tmp.0.join("mute.mp4");
    export_mp4(&project, &mute_path).unwrap();
    let muted = decode_mono(&mute_path);
    assert!(
        band_rms(&muted, 1600, 5600) < band_rms(&plain, 1600, 5600) * 0.7,
        "muted+solo voice should drop the voice band"
    );
}
