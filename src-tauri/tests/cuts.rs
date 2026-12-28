use std::fs;
use vedia_lib::{
    documents::export_document,
    model::{BgmClip, EpisodeCut, Project, ReviewMark, Shot},
    project_io::{load_project_file, save_project_file},
    timeutil::{new_id, now_iso},
};

#[test]
fn cuts_round_trip_without_altering_the_live_timeline() {
    let folder = std::env::temp_dir().join(format!("vedia-cut-test-{}", new_id()));
    let file = folder.join("作品.json");
    let subtitles = folder.join("当前.srt");
    let mut project = Project::new("测试", "9:16", "25/1");
    save_project_file(&file, &mut project).unwrap();
    assert!(!fs::read_to_string(&file).unwrap().contains("\"cuts\""));
    let mut project = load_project_file(&file).unwrap();
    let episode = &mut project.episodes[0];
    assert!(episode.cuts.is_empty());
    let shot = &mut episode.scenes[0].shots[0];
    shot.dialogue_text = "初剪对白".into();
    shot.subtitle_enabled = true;
    shot.review_marks.push(ReviewMark {
        id: new_id(),
        category: "接戏".into(),
        text: "待复核".into(),
        offset_us: 100_000,
        picture_id: None,
        voice_id: None,
        picture_in_us: 0,
        voice_in_us: 0,
        redo: true,
        resolved: false,
    });
    episode.cuts.push(EpisodeCut {
        id: new_id(),
        name: "导演版".into(),
        created_at: now_iso(),
        scenes: episode.scenes.clone(),
        bgm_clips: vec![BgmClip {
            id: new_id(),
            asset_id: "bgm".into(),
            label: "片头".into(),
            timeline_start_us: 500_000,
            trim_in_us: 300_000,
            trim_out_us: 1_000_000,
            volume: 0.25,
            muted: true,
        }],
        audio_mix: Default::default(),
    });
    let mut live = Shot::new(1, "新镜头");
    live.dialogue_text = "交付对白".into();
    live.subtitle_enabled = true;
    live.fallback_duration_us = 2_000_000;
    episode.scenes[0].shots = vec![live];
    save_project_file(&file, &mut project).unwrap();
    let loaded = load_project_file(&file).unwrap();
    let cut = &loaded.episodes[0].cuts[0];
    assert_eq!(cut.name, "导演版");
    assert_eq!(cut.bgm_clips[0].trim_in_us, 300_000);
    assert_eq!(cut.scenes[0].shots[0].review_marks[0].text, "待复核");
    assert_eq!(cut.scenes[0].shots[0].dialogue_text, "初剪对白");
    assert_eq!(loaded.assemble_active_episode()[0].duration_us, 2_000_000);
    export_document(&loaded, &subtitles, "srt").unwrap();
    let srt = fs::read_to_string(&subtitles).unwrap();
    assert!(srt.contains("交付对白") && !srt.contains("初剪对白"));
    let mut legacy = serde_json::to_value(&loaded).unwrap();
    legacy["settings"]
        .as_object_mut()
        .unwrap()
        .remove("audio_fade_ms");
    let path = folder.join("旧工程.vedia.json");
    fs::write(&path, serde_json::to_vec_pretty(&legacy).unwrap()).unwrap();
    let restored = load_project_file(&path).unwrap();
    assert_eq!(restored.settings.audio_fade_ms, 20);
    fs::remove_dir_all(folder).unwrap();
}
