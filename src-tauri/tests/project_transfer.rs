//! Desktop opening and re-saving of an extracted browser project.
use std::{
    fs,
    path::{Path, PathBuf},
};
use vedia_lib::{
    model::{Asset, AssetKind, Project},
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
};

struct Folder(PathBuf);
impl Folder {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("Vedia 交接 {}", new_id()));
        fs::create_dir_all(&base).unwrap();
        Self(base)
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn transfer(root: &Path) -> (PathBuf, Project) {
    let folder = root.join("雨夜 · 终剪");
    fs::create_dir_all(folder.join("media/thumbnails")).unwrap();
    let mut project = Project::new("候车 🎬", "16:9", "30000/1001");
    for (i, name) in [
        "000001-同一 镜头.MP4",
        "000002-同一 镜头.mp4",
        "000003-咖啡 e\u{301} 🎞️.mp4",
    ]
    .iter()
    .enumerate()
    {
        let source = format!("media/{name}");
        let thumb = format!("media/thumbnails/{i:06}.jpg");
        fs::write(folder.join(&source), format!("source {i}")).unwrap();
        fs::write(folder.join(&thumb), format!("thumbnail {i}")).unwrap();
        project.assets.push(Asset {
            id: new_id(),
            source_path: source,
            file_name: r"本地\同一 镜头.MP4".into(),
            kind: AssetKind::Video,
            duration_us: 1_000_000,
            width: Some(320),
            height: Some(180),
            has_audio: false,
            thumbnail_path: Some(thumb),
        });
    }
    let mut shared = project.assets[0].clone();
    shared.id = new_id();
    project.assets.push(shared);
    let file = folder.join("project.vedia.json");
    fs::write(&file, serde_json::to_vec(&project).unwrap()).unwrap();
    (file, project)
}

fn originals(project: &Project) {
    for (asset, index) in project.assets.iter().zip([0, 1, 2, 0]) {
        assert!(Path::new(&asset.source_path).is_absolute());
        assert_eq!(
            fs::read_to_string(&asset.source_path).unwrap(),
            format!("source {index}")
        );
        assert_eq!(
            fs::read_to_string(asset.thumbnail_path.as_ref().unwrap()).unwrap(),
            format!("thumbnail {index}")
        );
    }
}

#[test]
fn save_as_offline_and_relocation_preserve_the_exact_sources() {
    let root = Folder::new();
    let (path, packed) = transfer(&root.0);
    let home = path.parent().unwrap();
    let mut edit = load_project_file(&path).unwrap();
    originals(&edit);
    let media = home.join("media");
    let offline = home.join("offline");
    fs::rename(&media, &offline).unwrap();
    edit.name = "调整台词".into();
    save_project_file(&path, &mut edit).unwrap();
    let copy = home.join("定稿.VEDIA.JSON");
    save_project_file(&copy, &mut edit).unwrap();
    for file in [&path, &copy] {
        let data: Project = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        assert_eq!(
            serde_json::to_value(data.assets).unwrap(),
            serde_json::to_value(&packed.assets).unwrap()
        );
        let opened = load_project_file(file).unwrap();
        assert!(!Path::new(&opened.assets[0].source_path).exists());
    }
    fs::rename(&offline, &media).unwrap();
    originals(&edit);
    // A different folder happens to have identically named media. A
    // Save As is a new document, not an implicit relink or media copy.
    let other = root.0.join("另一份");
    fs::create_dir_all(other.join("media")).unwrap();
    let unrelated = other.join(&packed.assets[0].source_path);
    fs::write(&unrelated, b"unrelated").unwrap();
    let outside = other.join("剪辑.vedia");
    save_project_file(&outside, &mut edit).unwrap();
    originals(&load_project_file(&outside).unwrap());
    assert_eq!(fs::read(&unrelated).unwrap(), b"unrelated");
    let moved = root.0.join("归档 · 移动后");
    fs::rename(home, &moved).unwrap();
    originals(&load_project_file(&moved.join("project.vedia.json")).unwrap());
}

#[test]
fn windows_paths_survive_and_portable_separators_cannot_escape_media() {
    let root = Folder::new();
    let (path, mut packed) = transfer(&root.0);
    let source = packed.assets[0].source_path.clone();
    packed.assets[0].source_path = source.replace('/', "\\");
    packed.assets[1].source_path = r"D:\Rushes\夜 雨.MOV".into();
    packed.assets[2].source_path = r"\\Server\Shared\拍摄 2.MP4".into();
    fs::write(&path, serde_json::to_vec(&packed).unwrap()).unwrap();
    let mut edit = load_project_file(&path).unwrap();
    assert_eq!(edit.assets[0].source_path, edit.assets[3].source_path);
    save_project_file(&path, &mut edit).unwrap();
    let disk: Project = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(disk.assets[0].source_path, source);
    for i in [1, 2] {
        assert_eq!(disk.assets[i].source_path, packed.assets[i].source_path);
    }
    for bad in [
        r"media\..\原片.mov",
        r"media\目录/原片.mov",
        r"media\D:\原片.mov",
        r"media/分镜\逃逸.mov",
        r"media\\文件.mov",
    ] {
        packed.assets[0].source_path = bad.into();
        fs::write(&path, serde_json::to_vec(&packed).unwrap()).unwrap();
        assert_eq!(load_project_file(&path).unwrap_err().code, "relative_media");
    }
}

#[cfg(unix)]
#[test]
fn opening_a_project_shortcut_uses_the_target_folder_and_keeps_literal_backslashes() {
    use std::os::unix::fs::symlink;
    let root = Folder::new();
    let (path, _) = transfer(&root.0);
    let shortcut = root.0.join("快捷方式.json");
    symlink(&path, &shortcut).unwrap();
    let mut project = load_project_file(&shortcut).unwrap();
    originals(&project);
    let original = path.parent().unwrap().join(r"media/原片\终剪.MP4");
    fs::write(&original, b"literal").unwrap();
    project.assets[0].source_path = original.to_str().unwrap().into();
    let saved = path.with_file_name("稍后再剪.vedia.json");
    save_project_file(&saved, &mut project).unwrap();
    let reopened = load_project_file(&saved).unwrap();
    assert_eq!(
        fs::read(&reopened.assets[0].source_path).unwrap(),
        b"literal"
    );
}

#[test]
fn document_diagnostics_are_localised_and_never_rewrite_an_input() {
    let root = Folder::new();
    let (path, packed) = transfer(&root.0);
    let original = serde_json::to_vec(&packed).unwrap();
    fs::write(&path, [b"\xef\xbb\xbf".as_slice(), &original].concat()).unwrap();
    originals(&load_project_file(&path).unwrap());
    let cases: &[(&[u8], &str, &str)] = &[
        (b"PK\x03\x04fake", "packed_project", "解压"),
        (b"", "invalid_project", "为空"),
        (b"\xff\xfe{\x00", "invalid_project", "UTF-8"),
        (b"{\n\"schema_version\":2,", "invalid_project", "第 2 行"),
        (br#"{"schema_version":999}"#, "unsupported_schema", "999"),
        (
            br#"{"schema_version":2,"id":123}"#,
            "invalid_project",
            "字段",
        ),
    ];
    for &(data, code, detail) in cases {
        fs::write(&path, data).unwrap();
        let error = load_project_file(&path).unwrap_err();
        assert_eq!(error.code, code);
        assert!(error.message.contains(detail));
        assert_eq!(fs::read(&path).unwrap(), data);
    }
}

#[test]
fn successful_rapid_saves_remember_disk_bytes_and_detect_a_same_size_external_edit() {
    let root = Folder::new();
    let (file, _) = transfer(&root.0);
    let mut project = load_project_file(&file).unwrap();
    let snapshot_time = project.updated_at.clone();
    for i in 0..12 {
        // An IPC call can carry the previous editor timestamp after the
        // last disk write or undo. It is not a reliable conflict detector.
        project.updated_at = snapshot_time.clone();
        project.name = format!("甲组 {i}");
        save_project_file(&file, &mut project).unwrap();
    }
    let timestamp = file.metadata().unwrap().modified().unwrap();
    let previous = fs::read_to_string(&file).unwrap();
    let external = previous.replace("甲组", "乙组");
    assert_eq!(previous.len(), external.len());
    fs::write(&file, &external).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(timestamp)
        .unwrap();
    project.updated_at = "2024-04-15T14:20:00Z".into();
    assert_eq!(
        save_project_file(&file, &mut project).unwrap_err().code,
        "project_changed"
    );
    assert_eq!(project.updated_at, "2024-04-15T14:20:00Z");
    assert_eq!(fs::read_to_string(&file).unwrap(), external);
    let copy = file.with_file_name("并行剪辑.vedia.json");
    save_project_file(&copy, &mut project).unwrap();
    assert_eq!(load_project_file(&copy).unwrap().name, "甲组 11");
    let mut reopened = load_project_file(&file).unwrap();
    assert_eq!(reopened.name, "乙组 11");
    reopened.name = "已核对".into();
    save_project_file(&file, &mut reopened).unwrap();
    assert_eq!(load_project_file(&file).unwrap().name, "已核对");
}

#[test]
fn media_thumbnails_and_existing_non_projects_are_never_save_targets() {
    let root = Folder::new();
    let (file, _) = transfer(&root.0);
    let mut project = load_project_file(&file).unwrap();
    let asset = project.assets[0].clone();
    for destination in [&asset.source_path, asset.thumbnail_path.as_ref().unwrap()] {
        let path = Path::new(destination);
        let original = fs::read(path).unwrap();
        let err = save_project_file(path, &mut project).unwrap_err();
        assert_eq!(err.code, "source_conflict");
        assert_eq!(fs::read(path).unwrap(), original);
        let offline = path.with_extension("offline");
        fs::rename(path, &offline).unwrap();
        assert_eq!(
            save_project_file(path, &mut project).unwrap_err().code,
            "source_conflict"
        );
        assert!(!path.exists());
        fs::rename(offline, path).unwrap();
    }
    let other = file.with_file_name("笔记.json");
    let bytes = br#"{"notes":"another document"}"#;
    fs::write(&other, bytes).unwrap();
    assert_eq!(
        save_project_file(&other, &mut project).unwrap_err().code,
        "existing_file"
    );
    assert_eq!(fs::read(other).unwrap(), bytes);
    originals(&project);
}

#[cfg(unix)]
#[test]
fn hard_links_project_shortcuts_and_read_only_projects_stay_intact() {
    use std::os::unix::fs::symlink;
    let root = Folder::new();
    let (file, _) = transfer(&root.0);
    let mut project = load_project_file(&file).unwrap();
    project.name = "只改内存".into();
    let link = root.0.join("剪辑.json");
    symlink(&file, &link).unwrap();
    assert_eq!(
        save_project_file(&link, &mut project).unwrap_err().code,
        "project_path"
    );
    assert!(link.is_symlink());
    let alias = root.0.join("同一文件.json");
    fs::hard_link(&project.assets[0].source_path, &alias).unwrap();
    assert_eq!(
        save_project_file(&alias, &mut project).unwrap_err().code,
        "source_conflict"
    );
    let before = fs::read(&file).unwrap();
    let original = file.metadata().unwrap().permissions();
    let mut locked = original.clone();
    locked.set_readonly(true);
    fs::set_permissions(&file, locked).unwrap();
    let error = save_project_file(&file, &mut project).unwrap_err();
    fs::set_permissions(&file, original).unwrap();
    assert_eq!(error.code, "read_only_project");
    assert_eq!(fs::read(&file).unwrap(), before);
    originals(&project);
}

#[test]
fn integer_project_rate_survives_reopening_and_all_three_native_exports() {
    use std::process::Command;
    use vedia_lib::{
        export_fcpxml::export_fcpxml,
        export_jianying::export_jianying_draft,
        media::{export_mp4, resolve_binary},
    };
    let root = Folder::new();
    let mut project = Project::new("逐格", "16:9", "12");
    project.settings.width = 320;
    project.settings.height = 180;
    project.episodes[0].scenes[0].shots[0].fallback_duration_us = 1_000_000;
    let file = root.0.join("项目.vedia.json");
    save_project_file(&file, &mut project).unwrap();
    let opened = load_project_file(&file).unwrap();
    assert_eq!(opened.settings.fps, "12");

    let xml = root.0.join("项目.fcpxml");
    export_fcpxml(&opened, &xml).unwrap();
    assert!(fs::read_to_string(xml)
        .unwrap()
        .contains(r#"frameDuration="1/12s""#));
    let json = export_jianying_draft(&opened, &root.0).unwrap();
    let draft = Path::new(&json.draft_dir).join("draft_content.json");
    let draft: serde_json::Value = serde_json::from_slice(&fs::read(draft).unwrap()).unwrap();
    assert_eq!(draft["fps"], 12.0);

    let file = root.0.join("剪辑.mp4");
    export_mp4(&opened, &file).unwrap();
    let info = Command::new(resolve_binary("ffprobe").unwrap())
        .args([
            "-v",
            "error",
            "-select_streams",
            "V:0",
            "-show_entries",
            "stream=avg_frame_rate,nb_frames",
            "-of",
            "json",
        ])
        .arg(file)
        .output()
        .unwrap();
    assert!(info.status.success());
    let info: serde_json::Value = serde_json::from_slice(&info.stdout).unwrap();
    assert_eq!(info["streams"][0]["avg_frame_rate"], "12/1");
    assert_eq!(info["streams"][0]["nb_frames"], "12");
}
