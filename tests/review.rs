use std::fs;
use vedia::editor::{Editor, MockRequest, ShotPatch};
use vedia::model::{AssetKind, SlotName};
use vedia::review::{episode_review, Severity};

fn mock(editor: &mut Editor, kind: AssetKind, duration_us: i64) -> String {
    editor
        .import_mock(MockRequest {
            kind,
            color: "red".into(),
            duration_us,
            with_audio: true,
            label: "检查".into(),
        })
        .unwrap()
        .asset_id
}

fn codes(editor: &Editor) -> Vec<String> {
    episode_review(&editor.project, &editor.dir)
        .into_iter()
        .map(|item| item.code)
        .collect()
}

#[test]
fn episode_review_separates_blocks_from_warnings_and_follows_edits() {
    let root = std::env::temp_dir().join(format!(
        "vedia-review-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = fs::remove_dir_all(&root);
    let mut editor = Editor::create(&root, "出片", "9:16", "25/1").unwrap();
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let bare = editor.add_shot(&scene, "空镜").unwrap();
    let spoken = editor.add_shot(&scene, "有台词").unwrap();
    editor
        .update_shot(
            &spoken,
            ShotPatch {
                title: None,
                picture_description: None,
                dialogue_text: Some("你好".into()),
                audio_mode: None,
                duration_locked: None,
                manual_duration_us: None,
            },
        )
        .unwrap();

    let first = episode_review(&editor.project, &editor.dir);
    assert!(first.iter().any(|item| item.code == "no_picture" && item.shot_id.as_deref() == Some(bare.as_str()) && item.severity == Severity::Block));
    assert!(first.iter().any(|item| item.code == "dialogue" && item.shot_id.as_deref() == Some(spoken.as_str()) && item.severity == Severity::Warn));
    assert!(!first.iter().any(|item| item.code == "duration"));

    editor
        .add_cue(0, 1_000_000, "你好", Some(spoken.clone()))
        .unwrap();
    assert!(!codes(&editor).iter().any(|code| code == "dialogue"));

    let picture = mock(&mut editor, AssetKind::Video, 3_000_000);
    let voice = mock(&mut editor, AssetKind::Audio, 1_000_000);
    let timed = editor.add_shot(&scene, "时长").unwrap();
    editor
        .add_version(&timed, SlotName::Picture, &picture, Some(0), Some(3_000_000))
        .unwrap();
    editor
        .add_version(&timed, SlotName::Voice, &voice, Some(0), Some(1_000_000))
        .unwrap();
    let pending = episode_review(&editor.project, &editor.dir);
    assert!(pending.iter().any(|item| item.code == "duration" && item.severity == Severity::Warn && item.shot_id.as_deref() == Some(timed.as_str())));
    assert!(pending.iter().any(|item| item.code == "not_on_timeline" && item.shot_id.as_deref() == Some(timed.as_str())));
    editor.resolve_duration(&timed, "accept").unwrap();
    assert!(!codes(&editor).iter().any(|code| code == "duration"));

    editor.assemble().unwrap();
    assert!(!codes(&editor).iter().any(|code| code == "not_on_timeline"));
    let rel = editor.project.asset(&picture).unwrap().relative_path.clone();
    let media = editor.dir.join(&rel);
    let parked = media.with_extension("gone");
    fs::rename(&media, &parked).unwrap();
    let missing = episode_review(&editor.project, &editor.dir);
    assert!(missing.iter().any(|item| item.code == "missing_media" && item.severity == Severity::Block));
    assert!(!missing.iter().any(|item| item.code == "no_picture" && item.shot_id.as_deref() == Some(timed.as_str())));
    fs::rename(&parked, &media).unwrap();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn place_one_shot_keeps_other_trims_and_subtitles_follow_only_while_attached() {
    let root = std::env::temp_dir().join(format!(
        "vedia-place-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = fs::remove_dir_all(&root);
    let mut editor = Editor::create(&root, "跟随", "16:9", "25/1").unwrap();
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let first = editor.add_shot(&scene, "前一镜").unwrap();
    let second = editor.add_shot(&scene, "后一镜").unwrap();
    let later = editor.add_shot(&scene, "还没放").unwrap();
    let picture = mock(&mut editor, AssetKind::Video, 3_000_000);
    let other = mock(&mut editor, AssetKind::Video, 3_000_000);
    editor.add_version(&first, SlotName::Picture, &picture, Some(0), Some(3_000_000)).unwrap();
    editor.add_version(&second, SlotName::Picture, &picture, Some(0), Some(3_000_000)).unwrap();
    editor.add_version(&later, SlotName::Picture, &other, Some(0), Some(2_000_000)).unwrap();
    editor.assemble().unwrap();
    let second_start = editor.project.episodes[0]
        .tracks
        .iter()
        .find(|track| track.kind == vedia::model::TrackKind::Picture)
        .unwrap()
        .clips[1]
        .timeline_start_us;
    editor
        .add_cue(second_start, second_start + 3_000_000, "跟着", Some(second.clone()))
        .unwrap();
    editor
        .add_cue(second_start, second_start + 800_000, "自己挪过", Some(second.clone()))
        .unwrap();
    let loose = editor
        .project
        .episodes[0]
        .subtitles
        .iter()
        .find(|cue| cue.text == "自己挪过")
        .unwrap()
        .id
        .clone();
    editor
        .update_cue(&loose, Some(second_start + 50_000), None, None)
        .unwrap();
    let first_clip = editor.project.episodes[0]
        .tracks
        .iter()
        .find(|track| track.kind == vedia::model::TrackKind::Picture)
        .unwrap()
        .clips[0]
        .id
        .clone();
    editor
        .update_clip(&first_clip, Some(500_000), Some(2_000_000), None, None)
        .unwrap();
    editor
        .place_shot_followed(&later, vedia::follow::TimelinePolicy::Auto)
        .unwrap();
    let pictures = &editor.project.episodes[0]
        .tracks
        .iter()
        .find(|track| track.kind == vedia::model::TrackKind::Picture)
        .unwrap()
        .clips;
    assert_eq!(pictures[0].source_in_us, 500_000);
    assert_eq!(pictures.len(), 3);
    assert_eq!(pictures[2].shot_id.as_deref(), Some(later.as_str()));
    let followed = editor
        .project
        .episodes[0]
        .subtitles
        .iter()
        .find(|cue| cue.text == "跟着")
        .unwrap();
    assert_eq!(followed.start_us, pictures[1].timeline_start_us);
    assert!(followed.follows_shot);
    let loose = editor
        .project
        .episodes[0]
        .subtitles
        .iter()
        .find(|cue| cue.text == "自己挪过")
        .unwrap();
    assert_eq!(loose.start_us, second_start + 50_000);
    assert!(!loose.follows_shot);

    let replacement = editor.dir.join("replacement.mp4");
    fs::copy(editor.dir.join(&editor.project.asset(&other).unwrap().relative_path), &replacement).unwrap();
    let missing = editor.project.asset(&picture).unwrap().relative_path.clone();
    fs::remove_file(editor.dir.join(&missing)).unwrap();
    editor.replace_asset_file(&picture, &replacement).unwrap();
    assert_eq!(editor.project.asset(&picture).unwrap().id, picture);
    assert!(editor.dir.join(&editor.project.asset(&picture).unwrap().relative_path).is_file());
    assert!(episode_review(&editor.project, &editor.dir).iter().all(|item| item.code != "missing_media" || item.asset_id.as_deref() != Some(picture.as_str())));
    let _ = fs::remove_dir_all(&root);
}
