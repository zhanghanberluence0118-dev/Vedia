use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};
use vedia_lib::{
    media::{probe_asset, probe_assets, resolve_binary},
    model::{EpisodeCut, Project, Shot, Take, TakeRating},
    project_io::{load_project_file, save_project_file},
    timeutil::{new_id, now_iso},
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn temp_dir(label: &str) -> Temp {
    let dir = std::env::temp_dir().join(format!("vedia-{label}-{}", new_id()));
    fs::create_dir_all(&dir).unwrap();
    Temp(dir)
}

fn ffmpeg() -> PathBuf {
    resolve_binary("ffmpeg").expect("requires FFmpeg on PATH")
}

fn make_video(path: &Path, with_audio: bool) {
    let mut cmd = Command::new(ffmpeg());
    cmd.args([
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=320x180:d=1:r=25",
    ]);
    if with_audio {
        cmd.args(["-f", "lavfi", "-i", "sine=f=440:d=1:r=48000", "-shortest"]);
    } else {
        cmd.arg("-an");
    }
    cmd.args(["-c:v", "mpeg4"]);
    assert!(cmd.arg(path).status().unwrap().success());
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

#[test]
fn rejects_missing_empty_and_corrupt_media() {
    let tmp = temp_dir("坏文件");
    let missing = tmp.0.join("missing.mp4");
    assert_eq!(
        probe_asset(&missing, &tmp.0).unwrap_err().code,
        "file_not_found"
    );

    let empty = tmp.0.join("空 文件.mp4");
    fs::write(&empty, []).unwrap();
    let empty_err = probe_asset(&empty, &tmp.0).unwrap_err();
    assert_eq!(empty_err.code, "invalid_media");
    assert!(empty_err.message.contains("空文件"));

    let corrupt = tmp.0.join("损坏#片段.mov");
    fs::write(&corrupt, b"not a media file").unwrap();
    assert_eq!(
        probe_asset(&corrupt, &tmp.0).unwrap_err().code,
        "invalid_media"
    );
}

#[test]
fn failed_batch_probe_removes_generated_thumbs() {
    let tmp = temp_dir("batch-thumbs");
    let good = tmp.0.join("ok.mp4");
    make_video(&good, true);
    let bad = tmp.0.join("bad.mp4");
    fs::write(&bad, b"broken").unwrap();
    let thumbs = tmp.0.join("thumbs");
    let err = probe_assets(&[good, bad], &thumbs).unwrap_err();
    assert_eq!(err.code, "invalid_media");
    let leftover = fs::read_dir(&thumbs)
        .map(|entries| entries.count())
        .unwrap_or(0);
    assert_eq!(leftover, 0, "rejected import left thumbnail cache files");
}

#[test]
fn probes_unicode_spaces_and_long_paths() {
    let tmp = temp_dir("路径");
    let mut nested = tmp.0.clone();
    for i in 0..8 {
        nested.push(format!("很长的目录 {i} with spaces & #marks"));
    }
    fs::create_dir_all(&nested).unwrap();
    let video = nested.join("镜头 A #1 (无音轨).mp4");
    make_video(&video, false);
    assert!(
        video.to_string_lossy().chars().count() > 180,
        "expected a long nested path, got {}",
        video.display()
    );
    let asset = probe_asset(&video, &tmp.0).unwrap();
    assert_eq!(asset.file_name, "镜头 A #1 (无音轨).mp4");
    assert!(!asset.has_audio);
    assert_eq!(asset.width, Some(320));
    assert!(asset.duration_us >= 900_000);
}

#[test]
fn silent_video_exports_without_original_audio_track() {
    let tmp = temp_dir("silent-export");
    let video = tmp.0.join("silent.mp4");
    make_video(&video, false);
    let picture = probe_asset(&video, &tmp.0).unwrap();
    assert!(!picture.has_audio);

    let mut project = Project::new("无音轨", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    let pic = take(&picture.id, picture.duration_us);
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    shot.active_picture_id = Some(pic.id.clone());
    shot.picture_takes.push(pic);
    shot.dialogue_text = "只有画面".into();
    project.assets = vec![picture];

    let assembled = project.assemble_active_episode();
    assert_eq!(assembled.len(), 1);
    assert!(assembled[0].picture_asset.as_ref().unwrap().has_audio == false);
    assert!(assembled[0].duration_us >= 900_000);

    let out = tmp.0.join("silent-out.mp4");
    let result = vedia_lib::media::export_mp4(&project, &out).unwrap();
    assert!(result.duration_us >= 900_000);
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(probe.status.success());
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    let streams = info["streams"].as_array().unwrap();
    assert!(streams.iter().any(|s| s["codec_type"] == "video"));
    assert!(streams.iter().any(|s| s["codec_type"] == "audio"));
}

#[test]
fn project_round_trip_keeps_v2_schema_unicode_paths_and_cuts() {
    let tmp = temp_dir("工程 保存");
    let file = tmp.0.join("雨夜 方案.vedia.json");
    let mut project = Project::new("短剧 & 特别篇", "9:16", "25/1");
    project.assets.push(vedia_lib::model::Asset {
        id: "asset-1".into(),
        source_path: tmp
            .0
            .join("素材 目录")
            .join("镜头 #1.mp4")
            .to_string_lossy()
            .into_owned(),
        file_name: "镜头 #1.mp4".into(),
        kind: vedia_lib::model::AssetKind::Video,
        duration_us: 2_000_000,
        width: Some(1080),
        height: Some(1920),
        has_audio: false,
        thumbnail_path: None,
        peaks_path: None,
    });
    let episode = &mut project.episodes[0];
    episode.scenes[0].shots[0].dialogue_text = "第一稿".into();
    episode.cuts.push(EpisodeCut {
        id: new_id(),
        name: "导演初剪".into(),
        created_at: now_iso(),
        scenes: episode.scenes.clone(),
        bgm_clips: Vec::new(),
        audio_mix: Default::default(),
    });
    episode.scenes[0].shots[0].dialogue_text = "第二稿".into();
    save_project_file(&file, &mut project).unwrap();
    save_project_file(&file, &mut project).unwrap();

    let loaded = load_project_file(&file).unwrap();
    assert_eq!(loaded.schema_version, 2);
    assert_eq!(loaded.assets[0].file_name, "镜头 #1.mp4");
    assert!(!loaded.assets[0].has_audio);
    assert_eq!(loaded.episodes[0].cuts[0].name, "导演初剪");
    assert_eq!(
        loaded.episodes[0].cuts[0].scenes[0].shots[0].dialogue_text,
        "第一稿"
    );
    assert_eq!(loaded.episodes[0].scenes[0].shots[0].dialogue_text, "第二稿");

    let leftovers: Vec<_> = fs::read_dir(&tmp.0)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(".vedia-"))
        .collect();
    assert!(leftovers.is_empty(), "temporary save files leaked: {leftovers:?}");
}

#[test]
fn rejects_empty_truncated_and_foreign_project_files() {
    let tmp = temp_dir("坏工程");
    let empty = tmp.0.join("empty.vedia.json");
    fs::write(&empty, []).unwrap();
    assert_eq!(
        load_project_file(&empty).unwrap_err().code,
        "invalid_project"
    );

    let truncated = tmp.0.join("truncated.vedia.json");
    fs::write(&truncated, "{\"schema_version\":2").unwrap();
    assert_eq!(
        load_project_file(&truncated).unwrap_err().code,
        "invalid_project"
    );

    let mut project = Project::new("旧", "9:16", "25/1");
    project.active_episode_id = "missing".into();
    let broken = tmp.0.join("no-episode.vedia.json");
    fs::write(&broken, serde_json::to_string(&project).unwrap()).unwrap();
    assert_eq!(
        load_project_file(&broken).unwrap_err().code,
        "invalid_episode"
    );
}

#[test]
fn restoring_a_cut_does_not_mutate_saved_alternates() {
    let mut project = Project::new("方案回滚", "9:16", "25/1");
    let episode = &mut project.episodes[0];
    episode.scenes[0].shots[0].dialogue_text = "初剪".into();
    let cut_scenes = episode.scenes.clone();
    episode.cuts.push(EpisodeCut {
        id: "cut-a".into(),
        name: "初剪".into(),
        created_at: now_iso(),
        scenes: cut_scenes,
        bgm_clips: Vec::new(),
        audio_mix: Default::default(),
    });
    episode.scenes[0].shots.push(Shot::new(2, "加镜"));
    episode.scenes[0].shots[0].dialogue_text = "改词".into();

    let restored = episode.cuts[0].scenes.clone();
    episode.scenes = restored;
    assert_eq!(episode.scenes[0].shots.len(), 1);
    assert_eq!(episode.scenes[0].shots[0].dialogue_text, "初剪");
    assert_eq!(episode.cuts[0].scenes[0].shots[0].dialogue_text, "初剪");
    episode.scenes[0].shots[0].dialogue_text = "恢复后再改".into();
    assert_eq!(episode.cuts[0].scenes[0].shots[0].dialogue_text, "初剪");
}

#[test]
fn long_episode_load_assemble_and_save_stay_responsive() {
    let tmp = temp_dir("长剧集");
    let file = tmp.0.join("120镜.vedia.json");
    let mut project = Project::new("长剧集", "9:16", "25/1");
    project.episodes[0].scenes[0].shots = (1..=120)
        .map(|i| {
            let mut shot = Shot::new(i, format!("镜头 {i}"));
            shot.dialogue_text = format!("第 {i} 句，雨还在下。");
            shot.fallback_duration_us = 2_000_000;
            shot
        })
        .collect();

    let save_started = Instant::now();
    save_project_file(&file, &mut project).unwrap();
    let save_ms = save_started.elapsed().as_millis();

    let load_started = Instant::now();
    let loaded = load_project_file(&file).unwrap();
    let load_ms = load_started.elapsed().as_millis();

    let assemble_started = Instant::now();
    let mut assembled = 0;
    for _ in 0..40 {
        assembled = loaded.assemble_active_episode().len();
    }
    let assemble_ms = assemble_started.elapsed().as_millis();
    assert_eq!(assembled, 120);
    let total: i64 = loaded
        .assemble_active_episode()
        .iter()
        .map(|s| s.duration_us)
        .sum();
    assert_eq!(total, 240_000_000);

    println!(
        "long-episode bench: save={save_ms}ms load={load_ms}ms assemble40={assemble_ms}ms"
    );
    assert!(save_ms < 2_000, "saving 120 shots took {save_ms}ms");
    assert!(load_ms < 2_000, "loading 120 shots took {load_ms}ms");
    assert!(
        assemble_ms < 1_000,
        "assembling 120 shots x40 took {assemble_ms}ms"
    );
}
