use std::fs;
use vedia_lib::{
    model::{MediaOrigin, ProductionPrefs, Project},
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
};

#[test]
fn v2_projects_without_optional_production_fields_still_round_trip() {
    let folder = std::env::temp_dir().join(format!("vedia-compat-{}", new_id()));
    fs::create_dir_all(&folder).unwrap();
    let file = folder.join("legacy.vedia.json");
    let mut project = Project::new("旧工程", "9:16", "25/1");
    save_project_file(&file, &mut project).unwrap();
    let raw = fs::read_to_string(&file).unwrap();
    assert!(!raw.contains("\"production\""));
    assert!(!raw.contains("\"origin\""));
    let loaded = load_project_file(&file).unwrap();
    assert!(loaded.production.is_none());
    assert!(loaded.assets.iter().all(|asset| asset.origin.is_none()));

    let mut next = loaded;
    next.production = Some(ProductionPrefs {
        subtitle_position: Some("top".into()),
        subtitle_max_chars: Some(16),
        subtitle_max_lines: Some(2),
        subtitle_default: Some(true),
        export_captions: Some("enabled".into()),
    });
    save_project_file(&file, &mut next).unwrap();
    let again = load_project_file(&file).unwrap();
    assert_eq!(
        again.production.unwrap().subtitle_position.as_deref(),
        Some("top")
    );
    let _ = MediaOrigin {
        provider: "local".into(),
    };
    let _ = fs::remove_dir_all(folder);
}
