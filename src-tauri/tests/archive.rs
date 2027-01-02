use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use vedia_lib::{
    archive::{plan, write},
    model::{Asset, AssetKind, Episode, EpisodeCut, Project, Take},
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
};

struct Temp(PathBuf);

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setup() -> (Temp, Project, Vec<PathBuf>) {
    let folder = std::env::temp_dir().join(format!("vedia-archive-{}", new_id()));
    let source = folder.join("rushes");
    fs::create_dir_all(source.join("A")).unwrap();
    fs::create_dir_all(source.join("B")).unwrap();
    fs::write(source.join("A/画面.png"), b"original").unwrap();
    fs::write(source.join("B/画面.png"), b"other").unwrap();
    let hint = folder.join("private.jpg");
    fs::write(&hint, b"private").unwrap();
    let mut project = Project::new("末班/车", "9:16", "25");
    for (id, dir) in [("still", "A"), ("also", "A"), ("old", "B"), ("unused", "B")] {
        project.assets.push(Asset {
            id: id.into(),
            kind: AssetKind::Image,
            file_name: "画面.png".into(),
            source_path: source
                .join(dir)
                .join("画面.png")
                .to_string_lossy()
                .into_owned(),
            thumbnail_path: Some(hint.to_string_lossy().into_owned()),
            origin: None,
            duration_us: 3_000_000,
            width: Some(1080),
            height: Some(1920),
            has_audio: false,
        });
    }
    let take = |id: &str| -> Take {
        serde_json::from_value(json!({
            "id": new_id(), "asset_id": id, "label":"v1", "created_at":"",
            "trim_in_us":50_000, "trim_out_us":2_500_000
        }))
        .unwrap()
    };
    let first = &mut project.episodes[0].scenes[0].shots[0];
    first.picture_takes.push(take("still"));
    first.active_picture_id = Some(first.picture_takes[0].id.clone());
    let mut second = Episode::new(2, "第二集");
    let mut previous = second.scenes.clone();
    previous[0].shots[0].picture_takes.push(take("old"));
    second.cuts.push(EpisodeCut {
        id: new_id(),
        name: "历史".into(),
        created_at: String::new(),
        scenes: previous,
        bgm_clips: vec![],
    });
    second.scenes[0].shots[0].picture_takes.push(take("also"));
    project.episodes.push(second);
    (Temp(folder), project, vec![source])
}

#[test]
fn move_portable_archive_reopen_and_save_relative_paths() {
    let (root, project, sources) = setup();
    let existing = root.0.join("Vedia - 末班_车");
    fs::create_dir(&existing).unwrap();
    fs::write(existing.join("keep"), "existing").unwrap();
    let reviewed = plan(&project, &sources, &root.0).unwrap();
    assert_eq!(reviewed.unused, 1);
    assert_eq!(reviewed.entries.len(), 2);
    assert_eq!(reviewed.entries[0].references, 2);
    assert_eq!(reviewed.folder, root.0.join("Vedia - 末班_车 (2)"));
    let mut updates = Vec::new();
    let output = write(
        &project,
        &sources,
        &root.0,
        &reviewed,
        false,
        &AtomicBool::new(false),
        |p| updates.push(p.bytes),
    )
    .unwrap();
    assert_eq!(updates.last(), Some(&reviewed.bytes));
    assert_eq!(reviewed.bytes, fs::metadata(&output).unwrap().len() + 13);
    let raw = fs::read_to_string(&output).unwrap();
    assert!(!raw.contains("private.jpg"));
    assert!(!raw.contains("rushes"));
    assert_eq!(fs::read(existing.join("keep")).unwrap(), b"existing");
    let moved = root.0.join("moved");
    fs::rename(&reviewed.folder, &moved).unwrap();
    let file = moved.join("project.vedia.json");
    let mut reopened = load_project_file(&file).unwrap();
    assert_eq!(reopened.assets.len(), 3);
    assert_eq!(reopened.episodes[1].cuts.len(), 1);
    assert_eq!(
        reopened.assets[0].source_path,
        reopened.assets[1].source_path
    );
    assert_eq!(
        fs::read(&reopened.assets[0].source_path).unwrap(),
        b"original"
    );
    assert_eq!(fs::read(&reopened.assets[2].source_path).unwrap(), b"other");
    assert_eq!(
        reopened.assets[2].thumbnail_path.as_ref(),
        Some(&reopened.assets[2].source_path)
    );
    save_project_file(&file, &mut reopened).unwrap();
    let saved: Project = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert!(saved
        .assets
        .iter()
        .all(|a| a.source_path.starts_with("media/")));
    assert!(reopened
        .assets
        .iter()
        .all(|a| PathBuf::from(&a.source_path).is_absolute()));
}

#[test]
fn outside_roots_are_not_copied_and_offline_requires_opt_in() {
    let (root, project, sources) = setup();
    let only_a = vec![sources[0].join("A")];
    let reviewed = plan(&project, &only_a, &root.0).unwrap();
    assert!(reviewed.entries[1].reason.is_some());
    let attempt = |allow| {
        write(
            &project,
            &only_a,
            &root.0,
            &reviewed,
            allow,
            &AtomicBool::new(false),
            |_| {},
        )
    };
    assert_eq!(attempt(false).unwrap_err().code, "invalid_archive");
    assert!(!reviewed.folder.exists());
    let file = attempt(true).unwrap();
    let reopened = load_project_file(&file).unwrap();
    let offline = &reopened.assets[2];
    let path = PathBuf::from(&offline.source_path);
    assert!(path.starts_with(&reviewed.folder));
    assert_eq!(offline.id, "old");
    assert!(offline.thumbnail_path.is_none());
    assert!(!path.exists());
}

#[test]
fn source_or_destination_changes_invalidate_preflight() {
    let (root, project, sources) = setup();
    let first = plan(&project, &sources, &root.0).unwrap();
    fs::write(sources[0].join("A/画面.png"), b"changed size").unwrap();
    let attempt = |reviewed| {
        write(
            &project,
            &sources,
            &root.0,
            reviewed,
            false,
            &AtomicBool::new(false),
            |_| {},
        )
    };
    assert_eq!(attempt(&first).unwrap_err().code, "archive_changed");
    assert!(!first.folder.exists());
    let second = plan(&project, &sources, &root.0).unwrap();
    fs::create_dir(&second.folder).unwrap();
    assert_eq!(attempt(&second).unwrap_err().code, "archive_changed");
    assert_eq!(fs::read_dir(&second.folder).unwrap().count(), 0);
}

#[test]
fn cancellation_and_mid_copy_failure_rollback_only_owned_files() {
    let (root, project, sources) = setup();
    let reviewed = plan(&project, &sources, &root.0).unwrap();
    let flag = AtomicBool::new(false);
    let error = write(&project, &sources, &root.0, &reviewed, false, &flag, |_| {
        flag.store(true, Ordering::Release)
    })
    .unwrap_err();
    assert_eq!(error.code, "cancelled");
    assert!(!reviewed.folder.exists());
    flag.store(false, Ordering::Release);
    let visitor = reviewed.folder.join("keep.txt");
    let error = write(&project, &sources, &root.0, &reviewed, false, &flag, |_| {
        fs::write(&visitor, b"not ours").unwrap();
        fs::remove_file(sources[0].join("B/画面.png")).unwrap();
    })
    .unwrap_err();
    assert_eq!(error.code, "archive_changed");
    assert!(!reviewed.folder.join("project.vedia.json").exists());
    assert!(!reviewed.folder.join("media").exists());
    assert_eq!(fs::read(visitor).unwrap(), b"not ours");
}

#[test]
fn reject_unsafe_relative_source_but_ignore_invalid_thumbnail() {
    let (root, mut project, _) = setup();
    let json = root.0.join("sample.vedia.json");
    for path in [
        "../a.mp4",
        "media/../a.mp4",
        "media/../private.jpg",
        "media/a\\..\\b",
        "media/C:/file.mov",
        "media//alias.mov",
    ] {
        project.assets[0].source_path = path.into();
        fs::write(&json, serde_json::to_vec(&project).unwrap()).unwrap();
        assert_eq!(load_project_file(&json).unwrap_err().code, "relative_media");
    }
    project.assets[0].source_path = "media/shot01.png".into();
    project.assets[0].thumbnail_path = Some("../secret.jpg".into());
    fs::write(&json, serde_json::to_vec(&project).unwrap()).unwrap();
    let reopened = load_project_file(&json).unwrap();
    assert!(reopened.assets[0].thumbnail_path.is_none());
    assert_eq!(
        PathBuf::from(&reopened.assets[0].source_path),
        root.0.join("media/shot01.png")
    );
}

#[cfg(unix)]
#[test]
fn do_not_collect_hidden_symlink_or_non_media_sources() {
    use std::os::unix::fs::symlink;
    let (root, mut project, sources) = setup();
    let base = &sources[0];
    symlink(base.join("A"), base.join("jump")).unwrap();
    fs::write(base.join(".hidden.mov"), b"private").unwrap();
    fs::write(base.join("secret.txt"), b"private").unwrap();
    for name in [
        "jump/画面.png",
        ".hidden.mov",
        "secret.txt",
        "../private.jpg",
    ] {
        project.assets[0].source_path = base.join(name).to_string_lossy().into_owned();
        assert!(plan(&project, &sources, &root.0).unwrap().entries[0]
            .reason
            .is_some());
    }
    symlink(base, root.0.join("media")).unwrap();
    project.assets[0].source_path = "media/A/画面.png".into();
    let json = root.0.join("unsafe.json");
    fs::write(&json, serde_json::to_vec(&project).unwrap()).unwrap();
    assert_eq!(load_project_file(&json).unwrap_err().code, "relative_media");
}
