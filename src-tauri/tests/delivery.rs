use std::{fs, path::PathBuf, process::Command};
use vedia_lib::{
    documents::export_document,
    export_presets::{estimate_export, missing_export_media, resolve_preset},
    media::{cleanup_export_temps, resolve_binary},
    model::{Asset, AssetKind, Marker, Project, Take, TakeRating},
    progress::{parse_ffmpeg_progress_line, progress_percent},
    project_io::{load_project_file, save_project_file},
    snapshots::{clear_snapshots, list_snapshots, restore_snapshot, write_snapshot, MAX_SNAPSHOTS},
    timeutil::new_id,
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn old_v2_project_without_markers_or_preset_loads() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-v2-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let file = tmp.0.join("旧工程.vedia.json");
    let mut project = Project::new("旧版", "9:16", "25/1");
    save_project_file(&file, &mut project).unwrap();
    let raw = fs::read_to_string(&file).unwrap();
    assert!(!raw.contains("\"markers\""));
    assert!(!raw.contains("export_preset"));
    let loaded = load_project_file(&file).unwrap();
    assert_eq!(loaded.schema_version, 2);
    assert!(loaded.episodes[0].markers.is_empty());
    assert!(loaded.settings.export_preset.is_none());
}

#[test]
fn markers_round_trip_and_review_export() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-markers-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let file = tmp.0.join("审片.vedia.json");
    let mut project = Project::new("标记", "9:16", "25/1");
    project.episodes[0].markers.push(Marker {
        id: new_id(),
        time_us: 1_200_000,
        text: "口型对不上".into(),
        status: "pending".into(),
        created_at: String::new(),
    });
    save_project_file(&file, &mut project).unwrap();
    let loaded = load_project_file(&file).unwrap();
    assert_eq!(loaded.episodes[0].markers[0].text, "口型对不上");
    let md = tmp.0.join("意见.md");
    let json = tmp.0.join("意见.json");
    export_document(&loaded, &md, "review_md").unwrap();
    export_document(&loaded, &json, "review_json").unwrap();
    let markdown = fs::read_to_string(&md).unwrap();
    assert!(markdown.contains("[待改]"));
    assert!(markdown.contains("口型对不上"));
    let payload: serde_json::Value = serde_json::from_str(&fs::read_to_string(&json).unwrap()).unwrap();
    assert_eq!(payload["items"][0]["status"], "pending");
}

#[test]
fn missing_media_blocks_preset_export_and_estimates_size() {
    let mut project = Project::new("缺素材", "9:16", "25/1");
    let asset = Asset {
        id: "gone".into(),
        source_path: "/tmp/vedia-missing-source.mp4".into(),
        file_name: "丢失.mp4".into(),
        kind: AssetKind::Video,
        duration_us: 2_000_000,
        width: Some(320),
        height: Some(180),
        has_audio: false,
        thumbnail_path: None,
    };
    let take = Take {
        id: new_id(),
        asset_id: asset.id.clone(),
        label: "v1".into(),
        trim_in_us: 0,
        trim_out_us: 1_000_000,
        volume: 1.0,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
    };
    project.assets.push(asset);
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    shot.active_picture_id = Some(take.id.clone());
    shot.picture_takes.push(take);
    let missing = missing_export_media(&project);
    assert_eq!(missing.len(), 1);
    assert!(missing[0].reason.contains("画面"));
    let estimate = estimate_export(&project, Some("vertical_1080")).unwrap();
    assert_eq!(estimate.width, 1080);
    assert_eq!(estimate.height, 1920);
    assert_eq!(estimate.fps, "30/1");
    assert!(estimate.estimated_bytes > 0);
    let preset = resolve_preset(&project, Some("landscape_1080")).unwrap();
    assert_eq!((preset.width, preset.height), (1920, 1080));
}

#[test]
fn preset_export_reports_progress_and_cleans_cancel_residue() {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    };
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-preset-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let mut project = Project::new("预设", "9:16", "25/1");
    project.episodes[0].scenes[0].shots[0].fallback_duration_us = 1_000_000;
    let out = tmp.0.join("审片.mp4");
    let progress = Mutex::new(Vec::new());
    let result = vedia_lib::media::render_mp4_with_preset(
        &project,
        &out,
        Some("review_720"),
        &AtomicBool::new(false),
        |value| progress.lock().unwrap().push(value),
    )
    .unwrap();
    assert_eq!(result.duration_us, 1_000_000);
    assert!(!progress.lock().unwrap().is_empty());
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    assert_eq!(info["streams"][0]["width"], 720);
    assert_eq!(info["streams"][0]["height"], 1280);

    let leftover = tmp.0.join(".vedia-stale.mp4");
    fs::write(&leftover, b"partial").unwrap();
    cleanup_export_temps(&tmp.0);
    assert!(!leftover.exists());
    assert!(out.exists());

    let cancel_out = tmp.0.join("取消.mp4");
    fs::write(&cancel_out, b"keep").unwrap();
    project.episodes[0].scenes[0].shots[0].fallback_duration_us = 6_000_000;
    let flag = AtomicBool::new(false);
    let cancelled = vedia_lib::media::render_mp4_with_preset(
        &project,
        &cancel_out,
        Some("review_720"),
        &flag,
        |_| flag.store(true, Ordering::Release),
    );
    assert_eq!(cancelled.unwrap_err().code, "cancelled");
    assert_eq!(fs::read(&cancel_out).unwrap(), b"keep");
    assert!(fs::read_dir(&tmp.0)
        .unwrap()
        .flatten()
        .all(|e| !e.file_name().to_string_lossy().starts_with(".vedia-")));
}

#[test]
fn snapshot_rotation_restore_and_clear() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-snap-it-{}", new_id())));
    let mut project = Project::new("防崩", "16:9", "25/1");
    for i in 0..6 {
        project.name = format!("版本{i}");
        write_snapshot(&tmp.0, &project).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let listed = list_snapshots(&tmp.0, &project.id).unwrap();
    assert_eq!(listed.len(), MAX_SNAPSHOTS);
    let restored = restore_snapshot(std::path::Path::new(&listed[0].path)).unwrap();
    assert_eq!(restored.name, "版本5");
    assert_eq!(clear_snapshots(&tmp.0, &project.id).unwrap(), MAX_SNAPSHOTS);
    assert!(list_snapshots(&tmp.0, &project.id).unwrap().is_empty());
}

#[test]
fn ffmpeg_progress_parser_accepts_frame_and_time() {
    let tick = parse_ffmpeg_progress_line("frame=12").unwrap();
    assert_eq!(progress_percent(&tick, 2_000_000, Some(48)), Some(25));
    let time = parse_ffmpeg_progress_line("out_time_us=500000").unwrap();
    assert_eq!(progress_percent(&time, 2_000_000, None), Some(25));
}
