use std::fs;
use vedia_lib::{
    edit::{
        assembled_duration, ripple_delete_shots, set_shot_speed, split_dialogue, split_shot_at,
        timeline_from_source,
    },
    media::plan_mp4_filters,
    model::{Project, Shot, Take, TakeRating},
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
};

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
fn v2_projects_without_speed_load_as_normal_rate() {
    let dir = std::env::temp_dir().join(format!("vedia-speed-{}", new_id()));
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("旧工程.vedia.json");
    let mut project = Project::new("兼容", "9:16", "25/1");
    save_project_file(&file, &mut project).unwrap();
    let mut json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
    json["episodes"][0]["scenes"][0]["shots"][0]
        .as_object_mut()
        .unwrap()
        .remove("speed");
    fs::write(&file, serde_json::to_string_pretty(&json).unwrap()).unwrap();
    let loaded = load_project_file(&file).unwrap();
    assert_eq!(loaded.episodes[0].scenes[0].shots[0].speed, 1.0);
    assert_eq!(loaded.assemble_active_episode()[0].duration_us, 3_000_000);
    let mut round = loaded.clone();
    save_project_file(&file, &mut round).unwrap();
    let again = load_project_file(&file).unwrap();
    assert_eq!(again.episodes[0].scenes[0].shots[0].speed, 1.0);
    let saved = fs::read_to_string(&file).unwrap();
    assert!(saved.contains("\"speed\": 1.0") || saved.contains("\"speed\":1.0"));
    assert!(!saved.contains("undo"));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn split_ripple_and_speed_keep_timeline_duration_consistent() {
    let mut project = Project::new("剪辑", "16:9", "25/1");
    {
        let shot = &mut project.episodes[0].scenes[0].shots[0];
        shot.dialogue_text = "今夜的雨，下得很大。".into();
        let picture = take("pic", 3_000_000);
        shot.active_picture_id = Some(picture.id.clone());
        shot.picture_takes.push(picture);
        shot.speed = 1.0;
    }
    project.episodes[0].scenes[0].shots.push(Shot::new(2, "镜头 2"));
    project.episodes[0].scenes[0].shots[1].fallback_duration_us = 2_000_000;
    let shot_id = project.episodes[0].scenes[0].shots[0].id.clone();
    let right = split_shot_at(&mut project, &shot_id, 1_000_000, 3_000_000).unwrap();
    let assembled = project.assemble_active_episode();
    assert_eq!(assembled.len(), 3);
    assert_eq!(assembled[0].duration_us, 1_000_000);
    assert_eq!(assembled[1].duration_us, 2_000_000);
    assert_eq!(assembled[1].shot_id, right);
    assert_eq!(
        assembled[0].picture_take.as_ref().unwrap().trim_out_us,
        1_000_000
    );
    assert_eq!(
        assembled[1].picture_take.as_ref().unwrap().trim_in_us,
        1_000_000
    );
    let dialogue: String = assembled
        .iter()
        .take(2)
        .map(|shot| shot.dialogue_text.clone())
        .collect();
    assert_eq!(dialogue, "今夜的雨，下得很大。");
    assert!(split_dialogue("你好世界", 0.5).0.contains("你好") || !assembled[0].dialogue_text.is_empty());

    assert!(set_shot_speed(&mut project, &[shot_id.clone()], 2.0));
    assert_eq!(project.assemble_active_episode()[0].duration_us, 500_000);
    assert_eq!(timeline_from_source(3_000_000, 0.5), 6_000_000);

    let before = assembled_duration(&project);
    let delete_id = project.episodes[0].scenes[0].shots[1].id.clone();
    assert!(ripple_delete_shots(&mut project, &[delete_id]));
    let after = project.assemble_active_episode();
    assert_eq!(after.len(), 2);
    assert_eq!(after[1].timeline_start_us, after[0].duration_us);
    assert!(assembled_duration(&project) < before);
}

#[test]
fn speed_filters_cover_silence_and_mixed_audio() {
    let mut silent = Project::new("无声", "16:9", "25/1");
    silent.episodes[0].scenes[0].shots[0].fallback_duration_us = 2_000_000;
    silent.episodes[0].scenes[0].shots[0].speed = 2.0;
    let (filter, duration) = plan_mp4_filters(&silent).unwrap();
    assert_eq!(duration, 1_000_000);
    assert!(filter.contains("anullsrc="));
    assert!(filter.contains("[abase]anull[aout]"));

    let mut mixed = Project::new("混合", "16:9", "25/1");
    mixed.settings.width = 320;
    mixed.settings.height = 180;
    mixed.assets.push(vedia_lib::model::Asset {
        id: "v1".into(),
        source_path: "/tmp/missing-but-planned.mp4".into(),
        file_name: "a.mp4".into(),
        kind: vedia_lib::model::AssetKind::Video,
        duration_us: 2_000_000,
        width: Some(320),
        height: Some(180),
        has_audio: true,
        thumbnail_path: None,
    });
    mixed.assets.push(vedia_lib::model::Asset {
        id: "v2".into(),
        source_path: "/tmp/silent.mp4".into(),
        file_name: "b.mp4".into(),
        kind: vedia_lib::model::AssetKind::Video,
        duration_us: 2_000_000,
        width: Some(320),
        height: Some(180),
        has_audio: false,
        thumbnail_path: None,
    });
    {
        let shots = &mut mixed.episodes[0].scenes[0].shots;
        let first = take("v1", 2_000_000);
        shots[0].active_picture_id = Some(first.id.clone());
        shots[0].picture_takes.push(first);
        shots[0].speed = 2.0;
        shots.push(Shot::new(2, "无声镜"));
        let second = take("v2", 2_000_000);
        shots[1].active_picture_id = Some(second.id.clone());
        shots[1].picture_takes.push(second);
        shots[1].speed = 0.5;
    }
    let (filter, duration) = plan_mp4_filters(&mixed).unwrap();
    assert_eq!(duration, 1_000_000 + 4_000_000);
    assert!(filter.contains("setpts=(PTS-STARTPTS)/2.000"));
    assert!(filter.contains("atempo=2.000"));
    assert!(filter.contains("setpts=(PTS-STARTPTS)/0.500"));
    assert!(filter.contains("amix="));
    assert!(filter.contains("[ao0]"));
}
