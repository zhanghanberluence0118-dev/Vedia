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
