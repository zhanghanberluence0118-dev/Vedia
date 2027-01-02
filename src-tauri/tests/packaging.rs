use vedia_lib::model::{Project, ShotTransition};

#[test]
fn optional_mix_and_transition_fields_default_safely() {
    let mut project = Project::new("包装", "9:16", "25/1");
    assert!(project.settings.loudness_target().is_none());
    assert!(!project.settings.music_ducking);
    assert!(!project.settings.burn_subtitles);
    assert_eq!(project.settings.caption_style(), "default");
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    assert!(shot.transition_out.is_none());
    shot.transition_out = Some(ShotTransition {
        kind: "dissolve".into(),
        duration_us: 300_000,
    });
    let assembled = project.assemble_active_episode();
    assert_eq!(assembled[0].duration_us, 3_000_000);
    assert_eq!(
        assembled[0]
            .transition_out
            .as_ref()
            .and_then(|item| item.resolved())
            .map(|item| item.0),
        Some("dissolve")
    );
}

#[test]
fn legacy_v2_json_without_packaging_fields_still_loads() {
    let raw = r#"{
      "schema_version": 2,
      "id": "p",
      "name": "旧工程",
      "created_at": "2026-01-01T00:00:00Z",
      "updated_at": "2026-01-01T00:00:00Z",
      "settings": {"width":1080,"height":1920,"aspect":"9:16","fps":"25/1","audio_sample_rate":48000},
      "assets": [],
      "episodes": [{
        "id":"e","number":1,"title":"第 1 集","bgm_clips":[],
        "scenes":[{"id":"s","number":1,"title":"第 1 场","shots":[{
          "id":"h","number":1,"title":"镜头 1","picture_description":"","dialogue_text":"",
          "picture_takes":[],"active_picture_id":null,"voice_takes":[],"active_voice_id":null,
          "subtitle_enabled":true,"fallback_duration_us":3000000
        }]}]
      }],
      "active_episode_id":"e"
    }"#;
    let project: Project = serde_json::from_str(raw).unwrap();
    assert!(project.settings.loudness_lufs.is_none());
    assert!(project.episodes[0].scenes[0].shots[0].transition_out.is_none());
}
