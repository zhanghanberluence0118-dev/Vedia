use std::fs;
use vedia::editor::{Editor, MockRequest};
use vedia::model::{AssetKind, DurationStatus, SlotName, TrackKind};
use vedia::timeline::PlaceRequest;

fn mock(editor: &mut Editor, kind: AssetKind, duration_us: i64, label: &str) -> String {
    editor
        .import_mock(MockRequest {
            kind,
            color: "red".into(),
            duration_us,
            with_audio: true,
            label: label.into(),
        })
        .unwrap()
        .asset_id
}

#[test]
fn split_reorder_trim_delete_and_duration_resolve_keep_undo() {
    let root = std::env::temp_dir().join(format!(
        "vedia-edit-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = fs::remove_dir_all(&root);
    let mut editor = Editor::create(&root, "剪辑", "16:9", "25/1").unwrap();
    let picture = mock(&mut editor, AssetKind::Video, 4_000_000, "画面");
    let voice = mock(&mut editor, AssetKind::Audio, 2_000_000, "配音");
    assert_eq!(
        editor
            .project
            .asset(&picture)
            .unwrap()
            .derived
            .proxy_status,
        vedia::model::DerivedStatus::Pending
    );

    editor
        .place(PlaceRequest {
            asset_id: picture.clone(),
            track: TrackKind::Picture,
            timeline_start_us: None,
            source_in_us: Some(0),
            source_out_us: Some(2_000_000),
        })
        .unwrap();
    editor
        .place(PlaceRequest {
            asset_id: picture.clone(),
            track: TrackKind::Picture,
            timeline_start_us: None,
            source_in_us: Some(2_000_000),
            source_out_us: Some(4_000_000),
        })
        .unwrap();
    let first = editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips[0]
        .id
        .clone();
    editor.split_clip(&first, 1_000_000).unwrap();
    {
        let picture_track = editor.project.episodes[0].track(TrackKind::Picture).unwrap();
        assert_eq!(picture_track.clips.len(), 3);
        assert_eq!(picture_track.clips[0].timeline_duration_us, 1_000_000);
        assert_eq!(picture_track.clips[0].source_out_us, 1_000_000);
        assert_eq!(picture_track.clips[1].timeline_start_us, 1_000_000);
        assert_eq!(picture_track.clips[1].source_in_us, 1_000_000);
        assert_eq!(picture_track.clips[2].timeline_start_us, 2_000_000);
    }
    assert_eq!(
        editor.project.episodes[0]
            .track(TrackKind::Original)
            .unwrap()
            .clips
            .len(),
        3,
        "跟随画面的原声应一起分开"
    );
    let err = editor.split_clip(&first, 0).unwrap_err();
    assert_eq!(err.code, "invalid_trim");
    assert_eq!(
        editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips.len(),
        3
    );
    editor.undo().unwrap();
    assert_eq!(
        editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips.len(),
        2
    );
    editor.redo().unwrap();
    assert_eq!(
        editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips.len(),
        3
    );

    let last = editor.project.episodes[0]
        .track(TrackKind::Picture)
        .unwrap()
        .clips
        .last()
        .unwrap()
        .id
        .clone();
    editor.move_clip_to(&last, 0).unwrap();
    {
        let clips = &editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips;
        assert_eq!(clips[0].id, last);
        assert_eq!(clips[0].timeline_start_us, 0);
        let mut cursor = 0;
        for clip in clips {
            assert_eq!(clip.timeline_start_us, cursor);
            cursor += clip.timeline_duration_us;
        }
    }
    editor.undo().unwrap();

    let trim_id = editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips[0]
        .id
        .clone();
    editor
        .update_clip(&trim_id, Some(500_000), Some(2_000_000), None, None)
        .unwrap();
    {
        let clips = &editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips;
        assert_eq!(clips[0].source_in_us, 500_000);
        assert_eq!(clips[0].timeline_duration_us, 1_500_000);
        assert_eq!(clips[1].timeline_start_us, 1_500_000);
    }
    editor.undo().unwrap();

    let delete_id = editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips[0]
        .id
        .clone();
    editor.delete_clip(&delete_id).unwrap();
    assert_eq!(
        editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips[0].timeline_start_us,
        0
    );
    editor.undo().unwrap();
    assert!(editor
        .project
        .episodes[0]
        .track(TrackKind::Picture)
        .unwrap()
        .clips
        .iter()
        .any(|clip| clip.id == delete_id));

    editor
        .place(PlaceRequest {
            asset_id: voice.clone(),
            track: TrackKind::SoundEffect,
            timeline_start_us: Some(0),
            source_in_us: Some(0),
            source_out_us: Some(800_000),
        })
        .unwrap();
    editor
        .place(PlaceRequest {
            asset_id: voice.clone(),
            track: TrackKind::SoundEffect,
            timeline_start_us: Some(2_000_000),
            source_in_us: Some(0),
            source_out_us: Some(800_000),
        })
        .unwrap();
    let later = editor.project.episodes[0]
        .track(TrackKind::SoundEffect)
        .unwrap()
        .clips
        .iter()
        .max_by_key(|clip| clip.timeline_start_us)
        .unwrap()
        .id
        .clone();
    editor.move_clip(&later, -1).unwrap();
    let sfx = &editor.project.episodes[0]
        .track(TrackKind::SoundEffect)
        .unwrap()
        .clips;
    assert_eq!(sfx.iter().find(|clip| clip.id == later).unwrap().timeline_start_us, 0);
    editor.undo().unwrap();

    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let shot = editor.add_shot(&scene, "对白镜").unwrap();
    editor
        .add_version(&shot, SlotName::Picture, &picture, Some(0), None)
        .unwrap();
    editor
        .add_version(&shot, SlotName::Voice, &voice, Some(0), None)
        .unwrap();
    assert_eq!(
        editor.project.shot(&shot).unwrap().duration_status,
        DurationStatus::NeedsConfirm
    );
    let clips_before = editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips.len();
    editor.resolve_duration(&shot, "shorten_longer").unwrap();
    let resolved = editor.project.shot(&shot).unwrap();
    assert_eq!(resolved.duration_status, DurationStatus::Ok);
    let picture_out = resolved.slots.picture.current().unwrap().source_out_us.unwrap();
    let voice_span = editor
        .project
        .asset(&voice)
        .unwrap()
        .probe
        .as_ref()
        .unwrap()
        .duration_us
        .unwrap();
    assert!((picture_out - voice_span).abs() < 50_000);
    assert_eq!(
        editor.project.episodes[0].track(TrackKind::Picture).unwrap().clips.len(),
        clips_before,
        "改版本出点不会自动改时间线"
    );
    editor.undo().unwrap();
    assert_eq!(
        editor.project.shot(&shot).unwrap().duration_status,
        DurationStatus::NeedsConfirm
    );
    editor.resolve_duration(&shot, "accept").unwrap();
    assert!(editor.project.shot(&shot).unwrap().duration_acknowledged);
    assert_eq!(
        editor.project.shot(&shot).unwrap().duration_status,
        DurationStatus::Ok
    );
    editor
        .add_version(&shot, SlotName::Picture, &picture, Some(0), Some(1_500_000))
        .unwrap();
    assert!(!editor.project.shot(&shot).unwrap().duration_acknowledged);
    assert_eq!(
        editor.project.shot(&shot).unwrap().duration_status,
        DurationStatus::NeedsConfirm
    );

    let other = editor.add_shot(&scene, "后一镜").unwrap();
    editor.move_shot(&other, -1).unwrap();
    assert_eq!(editor.project.episodes[0].scenes[0].shots[0].id, other);
    editor.undo().unwrap();
    assert_eq!(editor.project.episodes[0].scenes[0].shots[0].id, shot);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn checkpoints_keep_a_few_older_copies_and_restore_after_confirming_the_name() {
    let root = std::env::temp_dir().join(format!(
        "vedia-history-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = fs::remove_dir_all(&root);
    let mut editor = Editor::create(&root, "回退", "16:9", "25/1").unwrap();
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    editor.add_shot(&scene, "第一镜").unwrap();
    assert_eq!(editor.checkpoints().len(), 1);
    let first = editor.checkpoints()[0].name.clone();
    editor.add_shot(&scene, "第二镜").unwrap();
    assert_eq!(editor.checkpoints().len(), 1, "快速连续修改只留一份旧项目");
    assert_eq!(editor.project.episodes[0].scenes[0].shots.len(), 2);
    assert!(editor.save_file_marked().unwrap());
    assert!(editor.checkpoints().len() >= 2);
    editor.restore_checkpoint(&first).unwrap();
    assert!(editor.project.episodes[0].scenes[0].shots.is_empty());
    assert!(!editor.can_undo());

    for n in 0..10 {
        editor.add_shot(&scene, &format!("镜{n}")).unwrap();
        let _ = editor.save_file_marked().unwrap();
    }
    assert_eq!(editor.checkpoints().len(), 8);
    let err = editor.restore_checkpoint("../project.json").unwrap_err();
    assert_eq!(err.code, "invalid_name");
    let other_root = root.join("other-parent");
    let other = Editor::create(&other_root, "另一", "16:9", "25/1").unwrap();
    let foreign = fs::read_to_string(other.dir.join("project.json")).unwrap();
    fs::write(
        editor.dir.join("history").join("project-1700000000000.json"),
        foreign,
    )
    .unwrap();
    let err = editor
        .restore_checkpoint("project-1700000000000.json")
        .unwrap_err();
    assert_eq!(err.code, "invalid_project");
    assert_eq!(editor.project.episodes[0].scenes[0].shots.len(), 10);
    let _ = fs::remove_dir_all(&root);
}
