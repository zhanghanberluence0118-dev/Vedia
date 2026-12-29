//! An editable project must reproduce the selected sources without leaking
//! adjacent dialogue, silently losing a track, or mutating a previous delivery.
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};
use vedia_lib::{
    export_fcpxml::export_fcpxml,
    export_jianying::export_jianying_draft,
    model::{Asset, AssetKind, BgmClip, Project, Take, TakeRating},
    timeutil::new_id,
};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("Vedia 互通 {}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn cut(dir: &Path) -> Project {
    let mut project = Project::new("夜 雨 & 雾", "16:9", "25/1");
    for (name, kind) in [
        ("原片.mov", AssetKind::Video),
        ("配音.wav", AssetKind::Audio),
    ] {
        project.assets.push(Asset {
            id: name.into(),
            file_name: name.into(),
            source_path: dir.join(name).to_string_lossy().into_owned(),
            kind,
            duration_us: 1_000_000,
            width: Some(320),
            height: Some(180),
            has_audio: true,
            thumbnail_path: None,
        });
    }
    let take = |id: &str, asset_id: &str, start, end| Take {
        id: id.into(),
        asset_id: asset_id.into(),
        label: id.into(),
        trim_in_us: start,
        trim_out_us: end,
        volume: 1.0,
        muted: false,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
    };
    let episode = &mut project.episodes[0];
    episode.title = "第 1 集 · 雨夜".into();
    let shot = &mut episode.scenes[0].shots[0];
    shot.title = "站台".into();
    // After a through-edit a short alternate picture and the end of
    // a voice take may remain alongside the selected 400 ms picture.
    shot.picture_takes = vec![
        take("备选画面", "原片.mov", 960_000, 1_000_000),
        take("主画面", "原片.mov", 500_000, 900_000),
    ];
    shot.active_picture_id = Some("主画面".into());
    shot.voice_takes = vec![take("尾音", "配音.wav", 966_667, 1_000_000)];
    shot.active_voice_id = Some("尾音".into());
    project
}

fn draft(project: &Project, dir: &Path) -> Value {
    let result = export_jianying_draft(project, dir).unwrap();
    serde_json::from_slice(
        &fs::read(Path::new(&result.draft_dir).join("draft_content.json")).unwrap(),
    )
    .unwrap()
}

#[test]
fn short_voice_tail_ends_at_its_own_out_point_in_both_edit_lists() {
    let temp = Temp::new();
    let mut project = cut(&temp.0);
    for picture in [true, false] {
        if !picture {
            project.episodes[0].scenes[0].shots[0].active_picture_id = None;
        }
        let json = draft(&project, &temp.0);
        assert_eq!(json["duration"], if picture { 400_000 } else { 100_000 });
        let voice = &json["tracks"][1]["segments"][0];
        assert_eq!(voice["source_timerange"]["start"], 966_667);
        assert_eq!(voice["source_timerange"]["duration"], 33_333);
        assert_eq!(voice["target_timerange"]["duration"], 33_333);
        let out = temp.0.join("剪辑.fcpxml");
        export_fcpxml(&project, &out).unwrap();
        let xml = fs::read_to_string(out).unwrap();
        assert!(
            xml.contains(r#"start="966667/1000000s" duration="33333/1000000s" srcEnable="audio""#)
        );
    }
}

#[test]
fn only_an_active_video_that_needs_a_frame_hold_blocks_the_edit_lists() {
    let temp = Temp::new();
    let mut project = cut(&temp.0);
    let out = temp.0.join("剪辑.fcpxml");
    fs::write(&out, b"approved").unwrap();
    let drafts = temp.0.join("草稿");
    project.episodes[0].scenes[0].shots[0].active_picture_id = Some("备选画面".into());
    for error in [
        export_fcpxml(&project, &out).unwrap_err(),
        export_jianying_draft(&project, &drafts).unwrap_err(),
    ] {
        assert_eq!(error.code, "short_video_take");
        for detail in ["雨夜", "站台", "备选画面", "0.1 秒", "MP4"] {
            assert!(error.message.contains(detail));
        }
    }
    assert_eq!(fs::read(&out).unwrap(), b"approved");
    assert!(!drafts.exists());
    project.assets[0].kind = AssetKind::Image;
    project.assets[0].has_audio = false;
    project.episodes[0].scenes[0].shots[0].picture_takes[0].trim_out_us = 4_960_000;
    assert_eq!(
        export_fcpxml(&project, &out).unwrap().total_duration_us,
        4_000_000
    );
    let still = draft(&project, &drafts);
    assert_eq!(still["duration"], 4_000_000);
    assert_eq!(still["materials"]["videos"][0]["duration"], 4_960_000);
    let xml = fs::read_to_string(out).unwrap();
    assert!(xml.contains(r#"duration="4960000/1000000s" hasVideo="1""#));
    assert_eq!(project.assets[0].duration_us, 1_000_000);
}

#[test]
fn broken_selected_references_are_not_exported_as_gaps_or_missing_audio() {
    let temp = Temp::new();
    let out = temp.0.join("剪辑.fcpxml");
    let drafts = temp.0.join("草稿");
    for case in 0..5 {
        let mut project = cut(&temp.0);
        let episode = &mut project.episodes[0];
        let shot = &mut episode.scenes[0].shots[0];
        match case {
            0 => shot.active_picture_id = Some("不存在".into()),
            1 => shot.picture_takes[1].asset_id = "丢失".into(),
            2 => shot.voice_takes[0].asset_id = "丢失".into(),
            3 => shot.voice_takes[0].trim_out_us += 1000,
            _ => episode.bgm_clips.push(BgmClip {
                id: new_id(),
                asset_id: "丢失".into(),
                label: "雷声".into(),
                timeline_start_us: 100_000,
                trim_in_us: 0,
                trim_out_us: 200_000,
                volume: 1.0,
                muted: false,
                fade_in_us: 0,
                fade_out_us: 0,
            }),
        }
        for error in [
            export_fcpxml(&project, &out).unwrap_err(),
            export_jianying_draft(&project, &drafts).unwrap_err(),
        ] {
            assert_eq!(error.code, "invalid_clip");
            assert!(error.message.contains("雨夜"));
            assert!(error
                .message
                .contains(if case == 4 { "雷声" } else { "站台" }));
        }
        assert!(!out.exists() && !drafts.exists());
    }
}

#[test]
fn long_unicode_titles_and_repeated_exports_keep_distinct_usable_drafts() {
    let temp = Temp::new();
    let mut project = cut(&temp.0);
    project.name = format!("...分镜\0{}", "雨巷🎬".repeat(60));
    project.episodes[0].title = "终章\r\n回放 / 萤火".into();
    let first = export_jianying_draft(&project, &temp.0).unwrap();
    let original = Path::new(&first.draft_dir).join("draft_content.json");
    fs::write(&original, b"manually revised").unwrap();
    let second = export_jianying_draft(&project, &temp.0).unwrap();
    let second = Path::new(&second.draft_dir);
    let name = second.file_name().unwrap().to_str().unwrap();
    assert!(name.len() <= 255 && name.starts_with("分镜") && name.ends_with("萤火_2"));
    assert!(!name.chars().any(char::is_control));
    let file =
        |file| serde_json::from_slice::<Value>(&fs::read(second.join(file)).unwrap()).unwrap();
    let meta = file("draft_meta_info.json");
    let content = file("draft_content.json");
    assert_eq!(meta["draft_name"], name);
    assert_eq!(meta["draft_id"], content["id"]);
    assert_eq!(meta["draft_fold_path"], second.to_str().unwrap());
    assert_eq!(fs::read(original).unwrap(), b"manually revised");
}
