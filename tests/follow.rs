use std::fs;
use vedia::editor::{Editor, MockRequest};
use vedia::follow::TimelinePolicy;
use vedia::model::{AssetKind, DurationStatus, SlotName, TrackKind};
use vedia::source::AssetSource;

fn scratch() -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!(
        "vedia-follow-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _ = fs::remove_dir_all(&root);
    root
}

fn mock(editor: &mut Editor, kind: AssetKind, duration_us: i64, color: &str, label: &str) -> String {
    editor
        .import_mock(MockRequest {
            kind,
            color: color.into(),
            duration_us,
            with_audio: true,
            label: label.into(),
        })
        .unwrap()
        .asset_id
}

fn pictures(editor: &Editor) -> Vec<vedia::model::Clip> {
    let mut clips = editor.project.episodes[0]
        .track(TrackKind::Picture)
        .unwrap()
        .clips
        .clone();
    clips.sort_by_key(|clip| clip.timeline_start_us);
    clips
}

fn near(actual: i64, expected: i64) -> bool {
    (actual - expected).abs() < 80_000
}

#[test]
fn faithful_version_switch_keeps_later_splits_and_order() {
    let root = scratch();
    let mut editor = Editor::create(&root, "跟着走", "16:9", "25/1").unwrap();
    let wide = mock(&mut editor, AssetKind::Video, 4_000_000, "red", "长");
    let later = mock(&mut editor, AssetKind::Video, 4_000_000, "blue", "后");
    let short = mock(&mut editor, AssetKind::Video, 2_000_000, "green", "短");
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let first = editor.add_shot(&scene, "前一镜").unwrap();
    let second = editor.add_shot(&scene, "后一镜").unwrap();
    let wide_version = editor
        .add_version(&first, SlotName::Picture, &wide, Some(0), None)
        .unwrap();
    let short_version = editor
        .add_version(&first, SlotName::Picture, &short, Some(0), None)
        .unwrap();
    editor
        .set_current_version(&first, SlotName::Picture, &wide_version)
        .unwrap();
    editor
        .add_version(&second, SlotName::Picture, &later, Some(0), None)
        .unwrap();
    editor.assemble().unwrap();
    let second_clip = pictures(&editor)
        .into_iter()
        .find(|clip| clip.shot_id.as_deref() == Some(second.as_str()))
        .unwrap();
    editor
        .split_clip(
            &second_clip.id,
            second_clip.timeline_start_us + second_clip.timeline_duration_us / 2,
        )
        .unwrap();
    let before = pictures(&editor);
    assert_eq!(
        before
            .iter()
            .filter(|clip| clip.shot_id.as_deref() == Some(second.as_str()))
            .count(),
        2
    );
    let notice = editor
        .set_current_version_followed(&first, SlotName::Picture, &short_version, TimelinePolicy::Auto)
        .unwrap();
    assert!(notice.contains("秒"), "{notice}");
    let after = pictures(&editor);
    let first_clips: Vec<_> = after
        .iter()
        .filter(|clip| clip.shot_id.as_deref() == Some(first.as_str()))
        .collect();
    assert_eq!(first_clips.len(), 1);
    assert_eq!(first_clips[0].asset_id.as_deref(), Some(short.as_str()));
    assert!(near(first_clips[0].timeline_duration_us, 2_000_000));
    let second_clips: Vec<_> = after
        .iter()
        .filter(|clip| clip.shot_id.as_deref() == Some(second.as_str()))
        .collect();
    assert_eq!(second_clips.len(), 2, "后一镜的分割还在");
    assert!(second_clips[0].timeline_start_us < before[1].timeline_start_us);
    assert_eq!(second_clips[0].source_in_us, before.iter().find(|c| c.id == second_clips[0].id).unwrap().source_in_us);
    assert_eq!(after[0].shot_id.as_deref(), Some(first.as_str()));
    assert_eq!(after[1].shot_id.as_deref(), Some(second.as_str()));
    editor.undo().unwrap();
    assert_eq!(
        editor
            .project
            .shot(&first)
            .unwrap()
            .slots
            .picture
            .current_version_id
            .as_deref(),
        Some(wide_version.as_str())
    );
    assert_eq!(pictures(&editor).len(), 3);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn manual_split_asks_then_apply_or_keep() {
    let root = scratch();
    let mut editor = Editor::create(&root, "要问", "16:9", "25/1").unwrap();
    let wide = mock(&mut editor, AssetKind::Video, 4_000_000, "red", "长");
    let other = mock(&mut editor, AssetKind::Video, 3_000_000, "blue", "邻");
    let short = mock(&mut editor, AssetKind::Video, 2_000_000, "green", "短");
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let shot = editor.add_shot(&scene, "被剪过").unwrap();
    let neighbor = editor.add_shot(&scene, "旁边").unwrap();
    let wide_version = editor
        .add_version(&shot, SlotName::Picture, &wide, Some(0), None)
        .unwrap();
    let short_version = editor
        .add_version(&shot, SlotName::Picture, &short, Some(0), None)
        .unwrap();
    editor
        .set_current_version(&shot, SlotName::Picture, &wide_version)
        .unwrap();
    editor
        .add_version(&neighbor, SlotName::Picture, &other, Some(0), None)
        .unwrap();
    editor.assemble().unwrap();
    let shot_clip = pictures(&editor)
        .into_iter()
        .find(|clip| clip.shot_id.as_deref() == Some(shot.as_str()))
        .unwrap();
    editor
        .split_clip(&shot_clip.id, shot_clip.timeline_start_us + 1_500_000)
        .unwrap();
    let neighbor_parts: Vec<_> = pictures(&editor)
        .into_iter()
        .filter(|clip| clip.shot_id.as_deref() == Some(neighbor.as_str()))
        .map(|clip| clip.id)
        .collect();
    let err = editor
        .set_current_version_followed(&shot, SlotName::Picture, &short_version, TimelinePolicy::Auto)
        .unwrap_err();
    assert_eq!(err.code, "timeline_choice");
    let details = err.details.unwrap();
    assert!(details["changes"].as_array().unwrap().len() >= 2);
    assert_eq!(
        editor
            .project
            .shot(&shot)
            .unwrap()
            .slots
            .picture
            .current_version_id
            .as_deref(),
        Some(wide_version.as_str()),
        "还没选择时，镜头和时间线都不变"
    );
    assert_eq!(
        pictures(&editor)
            .iter()
            .filter(|clip| clip.shot_id.as_deref() == Some(shot.as_str()))
            .count(),
        2
    );

    let notice = editor
        .set_current_version_followed(&shot, SlotName::Picture, &short_version, TimelinePolicy::Keep)
        .unwrap();
    assert!(notice.contains("时间线保持"));
    assert_eq!(
        pictures(&editor)
            .iter()
            .filter(|clip| clip.shot_id.as_deref() == Some(shot.as_str()))
            .count(),
        2
    );
    assert!(pictures(&editor).iter().any(|clip| {
        clip.shot_id.as_deref() == Some(shot.as_str()) && clip.asset_id.as_deref() == Some(wide.as_str())
    }));
    editor.undo().unwrap();

    editor
        .set_current_version_followed(&shot, SlotName::Picture, &short_version, TimelinePolicy::Apply)
        .unwrap();
    let shot_clips: Vec<_> = pictures(&editor)
        .into_iter()
        .filter(|clip| clip.shot_id.as_deref() == Some(shot.as_str()))
        .collect();
    assert_eq!(shot_clips.len(), 1);
    assert_eq!(shot_clips[0].asset_id.as_deref(), Some(short.as_str()));
    let neighbor_now: Vec<_> = pictures(&editor)
        .into_iter()
        .filter(|clip| clip.shot_id.as_deref() == Some(neighbor.as_str()))
        .map(|clip| clip.id)
        .collect();
    assert_eq!(neighbor_now, neighbor_parts, "旁边那镜的片段还是原来的");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn reorder_stays_when_the_other_shot_changes_length() {
    let root = scratch();
    let mut editor = Editor::create(&root, "顺序", "16:9", "25/1").unwrap();
    let first_media = mock(&mut editor, AssetKind::Video, 4_000_000, "red", "甲");
    let second_media = mock(&mut editor, AssetKind::Video, 3_000_000, "blue", "乙");
    let shorter = mock(&mut editor, AssetKind::Video, 1_500_000, "green", "甲短");
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let first = editor.add_shot(&scene, "甲").unwrap();
    let second = editor.add_shot(&scene, "乙").unwrap();
    let long_version = editor
        .add_version(&first, SlotName::Picture, &first_media, Some(0), None)
        .unwrap();
    let short_version = editor
        .add_version(&first, SlotName::Picture, &shorter, Some(0), None)
        .unwrap();
    editor
        .set_current_version(&first, SlotName::Picture, &long_version)
        .unwrap();
    editor
        .add_version(&second, SlotName::Picture, &second_media, Some(0), None)
        .unwrap();
    editor.assemble().unwrap();
    let second_id = pictures(&editor)
        .into_iter()
        .find(|clip| clip.shot_id.as_deref() == Some(second.as_str()))
        .unwrap()
        .id;
    editor.move_clip_to(&second_id, 0).unwrap();
    editor
        .set_current_version_followed(&first, SlotName::Picture, &short_version, TimelinePolicy::Auto)
        .unwrap();
    let clips = pictures(&editor);
    assert_eq!(clips[0].id, second_id, "手动调到前面的镜头还在前面");
    assert_eq!(clips[0].timeline_start_us, 0);
    assert_eq!(clips[1].shot_id.as_deref(), Some(first.as_str()));
    assert_eq!(clips[1].asset_id.as_deref(), Some(shorter.as_str()));
    assert!(near(clips[1].timeline_duration_us, 1_500_000));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn shortening_the_longer_voice_updates_the_assembled_shot() {
    let root = scratch();
    let mut editor = Editor::create(&root, "时长", "16:9", "25/1").unwrap();
    let picture = mock(&mut editor, AssetKind::Video, 2_000_000, "red", "画面");
    let voice = mock(&mut editor, AssetKind::Audio, 4_000_000, "blue", "配音");
    let later = mock(&mut editor, AssetKind::Video, 2_000_000, "green", "后");
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let shot = editor.add_shot(&scene, "对白").unwrap();
    let next = editor.add_shot(&scene, "后面").unwrap();
    editor
        .add_version(&shot, SlotName::Picture, &picture, Some(0), None)
        .unwrap();
    editor
        .add_version(&shot, SlotName::Voice, &voice, Some(0), None)
        .unwrap();
    editor
        .add_version(&next, SlotName::Picture, &later, Some(0), None)
        .unwrap();
    editor.assemble().unwrap();
    let held = pictures(&editor)
        .into_iter()
        .find(|clip| clip.shot_id.as_deref() == Some(shot.as_str()))
        .unwrap();
    assert!(held.hold_last_frame);
    assert!(near(held.timeline_duration_us, 4_000_000));
    let next_clip = pictures(&editor)
        .into_iter()
        .find(|clip| clip.shot_id.as_deref() == Some(next.as_str()))
        .unwrap();
    editor
        .split_clip(&next_clip.id, next_clip.timeline_start_us + 800_000)
        .unwrap();
    let notice = editor
        .resolve_duration_followed(&shot, "shorten_longer", TimelinePolicy::Auto)
        .unwrap();
    assert!(notice.contains("秒"), "{notice}");
    assert_eq!(
        editor.project.shot(&shot).unwrap().duration_status,
        DurationStatus::Ok
    );
    let updated = pictures(&editor)
        .into_iter()
        .find(|clip| clip.shot_id.as_deref() == Some(shot.as_str()))
        .unwrap();
    assert!(!updated.hold_last_frame);
    assert!(near(updated.timeline_duration_us, 2_000_000));
    let next_parts: Vec<_> = pictures(&editor)
        .into_iter()
        .filter(|clip| clip.shot_id.as_deref() == Some(next.as_str()))
        .collect();
    assert_eq!(next_parts.len(), 2);
    assert!(near(next_parts[0].timeline_start_us, 2_000_000));
    let voice_out = editor
        .project
        .shot(&shot)
        .unwrap()
        .slots
        .voice
        .current()
        .unwrap()
        .source_out_us
        .unwrap();
    assert!(near(voice_out, 2_000_000));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn confirm_leaves_a_matching_timeline_and_asks_after_a_trim() {
    let root = scratch();
    let mut editor = Editor::create(&root, "确认", "16:9", "25/1").unwrap();
    let picture = mock(&mut editor, AssetKind::Video, 2_000_000, "red", "画面");
    let voice = mock(&mut editor, AssetKind::Audio, 4_000_000, "blue", "配音");
    let scene = editor.project.episodes[0].scenes[0].id.clone();
    let shot = editor.add_shot(&scene, "对白").unwrap();
    editor
        .add_version(&shot, SlotName::Picture, &picture, Some(0), None)
        .unwrap();
    editor
        .add_version(&shot, SlotName::Voice, &voice, Some(0), None)
        .unwrap();
    editor.assemble().unwrap();
    let clip_id = pictures(&editor)[0].id.clone();
    let before = pictures(&editor)[0].timeline_duration_us;
    let notice = editor
        .resolve_duration_followed(&shot, "accept", TimelinePolicy::Auto)
        .unwrap();
    assert!(notice.contains("本来就"));
    assert!(editor.project.shot(&shot).unwrap().duration_acknowledged);
    assert_eq!(pictures(&editor)[0].id, clip_id);
    assert_eq!(pictures(&editor)[0].timeline_duration_us, before);
    editor.undo().unwrap();
    editor
        .update_clip(&clip_id, Some(400_000), Some(2_000_000), None, None)
        .unwrap();
    let err = editor
        .resolve_duration_followed(&shot, "accept", TimelinePolicy::Auto)
        .unwrap_err();
    assert_eq!(err.code, "timeline_choice");
    assert!(!editor.project.shot(&shot).unwrap().duration_acknowledged);
    assert_eq!(pictures(&editor)[0].source_in_us, 400_000);
    editor
        .resolve_duration_followed(&shot, "accept", TimelinePolicy::Keep)
        .unwrap();
    assert!(editor.project.shot(&shot).unwrap().duration_acknowledged);
    assert_eq!(pictures(&editor)[0].source_in_us, 400_000);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn linked_sound_follows_the_picture_until_the_user_detaches_it() {
    let root = scratch();
    let mut editor = Editor::create(&root, "跟随", "16:9", "25/1").unwrap();
    let video = mock(&mut editor, AssetKind::Video, 4_000_000, "red", "带声");
    let other = mock(&mut editor, AssetKind::Video, 2_000_000, "blue", "另一");
    editor
        .place(vedia::timeline::PlaceRequest {
            asset_id: video.clone(),
            track: TrackKind::Picture,
            timeline_start_us: None,
            source_in_us: Some(0),
            source_out_us: Some(3_000_000),
        })
        .unwrap();
    editor
        .place(vedia::timeline::PlaceRequest {
            asset_id: other,
            track: TrackKind::Picture,
            timeline_start_us: None,
            source_in_us: Some(0),
            source_out_us: Some(2_000_000),
        })
        .unwrap();
    let picture = pictures(&editor)[0].id.clone();
    let original = editor.project.episodes[0]
        .track(TrackKind::Original)
        .unwrap()
        .clips[0]
        .id
        .clone();
    assert!(editor.project.episodes[0]
        .track(TrackKind::Original)
        .unwrap()
        .clips[0]
        .sync_picture_clip_id
        .is_some());
    editor
        .update_clip(&picture, Some(0), Some(2_000_000), None, None)
        .unwrap();
    let sound = editor.project.episodes[0]
        .track(TrackKind::Original)
        .unwrap()
        .clips
        .iter()
        .find(|clip| clip.id == original)
        .unwrap()
        .clone();
    assert!(near(sound.source_out_us, 2_000_000));
    assert!(sound.sync_picture_clip_id.is_some(), "修剪画面不应解开跟随");
    editor.move_clip_to(&picture, 1).unwrap();
    let sound = editor.project.episodes[0]
        .track(TrackKind::Original)
        .unwrap()
        .clips
        .iter()
        .find(|clip| clip.id == original)
        .unwrap()
        .clone();
    let picture_start = pictures(&editor)
        .iter()
        .find(|clip| clip.id == picture)
        .unwrap()
        .timeline_start_us;
    assert_eq!(sound.timeline_start_us, picture_start);
    let err = editor
        .update_clip_followed(&original, Some(200_000), Some(2_000_000), None, None, TimelinePolicy::Auto)
        .unwrap_err();
    assert_eq!(err.code, "timeline_choice");
    assert_eq!(
        editor.project.episodes[0]
            .track(TrackKind::Original)
            .unwrap()
            .clips
            .iter()
            .find(|clip| clip.id == original)
            .unwrap()
            .source_in_us,
        sound.source_in_us
    );
    editor
        .move_clip_followed(&original, Some(1), None, TimelinePolicy::Keep)
        .unwrap();
    assert!(editor.project.episodes[0]
        .track(TrackKind::Original)
        .unwrap()
        .clips
        .iter()
        .find(|clip| clip.id == original)
        .unwrap()
        .sync_picture_clip_id
        .is_some());
    editor
        .update_clip_followed(
            &original,
            Some(200_000),
            Some(2_000_000),
            None,
            None,
            TimelinePolicy::Apply,
        )
        .unwrap();
    let detached = editor.project.episodes[0]
        .track(TrackKind::Original)
        .unwrap()
        .clips
        .iter()
        .find(|clip| clip.id == original)
        .unwrap()
        .clone();
    assert!(detached.sync_picture_clip_id.is_none());
    assert!(near(detached.source_in_us, 200_000));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn staged_import_reports_probe_failure_without_keeping_the_file() {
    let root = scratch();
    let mut editor = Editor::create(&root, "导入", "16:9", "25/1").unwrap();
    let staged = editor.dir.join("media/.incoming/bad.mp4");
    fs::create_dir_all(staged.parent().unwrap()).unwrap();
    fs::write(&staged, b"this is not a video").unwrap();
    let err = editor
        .commit_staged(&staged, "bad.mp4", AssetSource::LocalImport)
        .unwrap_err();
    assert_eq!(err.code, "probe_failed");
    assert!(editor.project.assets.is_empty());
    assert!(!staged.exists());
    let _ = fs::remove_dir_all(&root);
}
