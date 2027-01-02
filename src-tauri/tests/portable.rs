//! End-to-end native interchange with the browser ZIP subset. The small
//! independent fixture writer puts project.vedia.json first, as the JS writer
//! does. The native writer can put it last after generating thumbnails.
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use vedia_lib::{
    archive::browser::{open, plan, write, Progress},
    model::{Asset, AssetKind, Episode, EpisodeCut, Project, Take},
    project_io::{load_project_file, save_project_file},
    timeutil::{new_id, now_iso},
};

const MANIFEST: &str = "project.vedia.json";
const STILL: &str = "media/素材/灯光 🎥.png";

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("vedia-zip-{}", new_id()));
        fs::create_dir_all(root.join("source")).unwrap();
        fs::create_dir(root.join("out")).unwrap();
        Self(root.canonicalize().unwrap())
    }
    fn output(&self) -> PathBuf {
        self.0.join("out")
    }
    fn source(&self) -> PathBuf {
        self.0.join("source")
    }
    fn archive(&self) -> PathBuf {
        self.0.join("样片 (2).vedia.zip")
    }
    fn remains(&self) -> Vec<PathBuf> {
        fs::read_dir(self.output())
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect()
    }
    fn reject(&self, bytes: &[u8]) -> String {
        let package = self.archive();
        fs::write(&package, bytes).unwrap();
        let mut complete = false;
        let error = open(&package, &self.output(), &AtomicBool::new(false), |p| {
            complete |= p.bytes == p.total || p.count == p.completed;
        })
        .unwrap_err();
        assert!(!complete, "premature success");
        assert!(self.remains().is_empty(), "leftovers: {:?}", self.remains());
        assert_eq!(fs::read(package).unwrap(), bytes);
        error.message
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn sample(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../public/samples/last-train/media")
        .join(name)
}

fn asset(id: &str, path: &Path, kind: AssetKind) -> Asset {
    Asset {
        id: id.to_owned(),
        kind,
        source_path: path.to_str().unwrap().to_owned(),
        file_name: format!(
            "分镜\\雨：Café #.{}",
            path.extension().unwrap().to_str().unwrap()
        ),
        thumbnail_path: None,
        origin: None,
        has_audio: kind == AssetKind::Audio,
        width: None,
        height: None,
        duration_us: 1_000_000,
    }
}

fn take(source: &str, out: i64) -> Take {
    serde_json::from_value(json!({
        "id": new_id(), "asset_id":source, "label":"候选", "created_at":now_iso(),
        "trim_in_us":125_000, "trim_out_us":out
    }))
    .unwrap()
}

fn still(root: &Temp) -> Project {
    let src = root.source().join("灯光 🎥.png");
    fs::copy(sample("rail.png"), &src).unwrap();
    let mut p = Project::new("夜/航", "16:9", "30000/1001");
    p.assets.push(asset("still", &src, AssetKind::Image));
    let shot = &mut p.episodes[0].scenes[0].shots[0];
    shot.picture_takes.push(take("still", 1_000_000));
    shot.active_picture_id = Some(shot.picture_takes[0].id.clone());
    p
}

fn all_tracks(root: &Temp) -> Project {
    let mut p = still(root);
    for (id, file, kind) in [
        ("alt", "1.mp4", AssetKind::Video),
        ("voice", "tick.wav", AssetKind::Audio),
        ("music", "rain.wav", AssetKind::Audio),
        ("old", "tick.png", AssetKind::Image),
    ] {
        let path = root.source().join(file);
        fs::copy(sample(file), &path).unwrap();
        p.assets.push(asset(id, &path, kind));
    }
    let mut alias = p.assets[0].clone();
    alias.id = "duplicate".into();
    p.assets.push(alias);
    p.assets.push(asset(
        "unused",
        &root.0.join("offline.png"),
        AssetKind::Image,
    ));
    let private = root.0.join("private-cache.jpg");
    fs::write(&private, "never include this").unwrap();
    for a in &mut p.assets {
        a.thumbnail_path = Some(private.display().to_string());
    }
    let live = &mut p.episodes[0].scenes[0].shots[0];
    live.picture_takes[0].trim_out_us = 3_000_000;
    live.picture_takes.push(take("alt", 900_000));
    live.voice_takes.push(take("voice", 750_000));
    live.active_voice_id = Some(live.voice_takes[0].id.clone());
    let mut next = Episode::new(2, "第二集");
    let mut scenes = next.scenes.clone();
    next.scenes[0].shots[0]
        .picture_takes
        .push(take("duplicate", 600_000));
    scenes[0].shots[0].picture_takes.push(take("old", 530_000));
    scenes[0].shots[0]
        .picture_takes
        .push(take("still", 6_000_000));
    next.cuts.push(EpisodeCut {
        id: new_id(),
        name: "旧剪辑".into(),
        created_at: now_iso(),
        scenes,
        bgm_clips: vec![serde_json::from_value(json!({
            "id":new_id(), "label":"雨", "asset_id":"music", "timeline_start_us":11_000,
            "trim_in_us":0, "trim_out_us":990_000, "muted":true, "fade_in_us":120_000
        }))
        .unwrap()],
    });
    p.episodes.push(next);
    p
}

fn assert_progress(events: &[Progress], count: usize) {
    let last = events.last().unwrap();
    assert_eq!(last.count, count);
    assert_eq!(last.completed, count);
    assert_eq!(last.bytes, last.total);
    for pair in events.windows(2) {
        assert_eq!(pair[0].count, count);
        assert_eq!(pair[0].total, last.total);
        assert!(pair[0].bytes < last.total && pair[0].bytes <= pair[1].bytes);
        assert!(pair[0].completed < count && pair[0].completed <= pair[1].completed);
    }
}

#[test]
fn originals_thumbnails_and_stored_edits_round_trip_without_cache_reads() {
    let root = Temp::new();
    let p = all_tracks(&root);
    let cancel = AtomicBool::new(false);
    let reviewed = plan(&p, &[root.source()], &root.output()).unwrap();
    assert_eq!(reviewed.unused, 1);
    assert_eq!(reviewed.entries.len(), 5);
    assert_eq!(reviewed.entries[0].references, 2);
    assert!(reviewed.entries.iter().all(|e| e.reason.is_none()));
    assert_eq!(reviewed.entries[0].relative, "media/000001-雨_Café _.png");
    let mut events = vec![];
    let written = write(
        &p,
        &[root.source()],
        &root.output(),
        &reviewed,
        &cancel,
        |e| events.push(e),
    )
    .unwrap();
    assert_progress(&events, 5);
    assert_eq!(written.path, reviewed.folder);
    assert_eq!((written.thumbnails, written.skipped), (3, 0));
    assert!(fs::metadata(&written.path).unwrap().len() > reviewed.bytes);
    assert_eq!(p.assets[0].duration_us, 1_000_000);
    assert_eq!(p.assets.len(), 7);
    let package = fs::read(&written.path).unwrap();
    assert!(!package.windows(18).any(|v| v == b"never include this"));
    events.clear();
    let opened = open(&written.path, &root.output(), &cancel, |e| events.push(e)).unwrap();
    assert_progress(&events, 9);
    let disk = fs::read_to_string(&opened.path).unwrap();
    assert!(!disk.contains("private-cache") && !disk.contains(root.0.to_str().unwrap()));
    assert_eq!(fs::read(written.path).unwrap(), package);
    assert_eq!(opened.project.assets.len(), 6);
    assert_eq!(opened.project.assets[0].duration_us, 6_000_000);
    assert_eq!(
        opened.project.assets[0].source_path,
        opened.project.assets[5].source_path
    );
    assert_eq!(
        serde_json::to_value(&p.episodes).unwrap(),
        serde_json::to_value(&opened.project.episodes).unwrap()
    );
    for a in &opened.project.assets {
        let source = p.asset(&a.id).unwrap();
        assert_eq!(
            fs::read(&source.source_path).unwrap(),
            fs::read(&a.source_path).unwrap()
        );
        let thumbnail = a.thumbnail_path.as_ref().unwrap();
        if a.kind == AssetKind::Image {
            assert_eq!(thumbnail, &a.source_path);
        } else {
            assert_ne!(thumbnail, &a.source_path);
            let png = fs::read(thumbnail).unwrap();
            let decoder = png::Decoder::new(std::io::Cursor::new(&png))
                .read_info()
                .unwrap();
            let (w, h) = decoder.info().size();
            if a.kind == AssetKind::Video {
                assert_eq!(w.max(h), 320);
            } else {
                assert_eq!((w, h), (1600, 64));
            }
        }
    }
    let mut reopened = load_project_file(&opened.path).unwrap();
    assert_eq!(
        serde_json::to_value(&opened.project).unwrap(),
        serde_json::to_value(&reopened).unwrap()
    );
    reopened.name = "可继续编辑".into();
    save_project_file(&opened.path, &mut reopened).unwrap();
    assert_eq!(load_project_file(&opened.path).unwrap().name, "可继续编辑");
    assert!(fs::read_to_string(opened.path)
        .unwrap()
        .contains("\"source_path\": \"media/"));
}

#[test]
fn plan_rechecks_descriptors_and_rejects_unavailable_or_unregistered_media() {
    let root = Temp::new();
    let mut p = still(&root);
    let output = root.output();
    let cancel = AtomicBool::new(false);
    let outside = plan(&p, &[], &output).unwrap();
    assert_eq!(outside.entries[0].bytes, 0);
    assert!(outside.entries[0].reason.is_some());
    assert!(write(&p, &[], &output, &outside, &cancel, |_| {}).is_err());
    let reviewed = plan(&p, &[root.source()], &output).unwrap();
    let mut forged = reviewed.clone();
    forged.entries[0].relative = "../bad.png".into();
    forged.folder = PathBuf::from(&p.assets[0].source_path);
    assert_eq!(
        write(&p, &[root.source()], &output, &forged, &cancel, |_| {})
            .unwrap_err()
            .code,
        "archive_changed"
    );
    assert_eq!(
        fs::read(&p.assets[0].source_path).unwrap(),
        fs::read(sample("rail.png")).unwrap()
    );
    fs::write(
        &p.assets[0].source_path,
        b"#EXTM3U\nhttps://example.invalid/live",
    )
    .unwrap();
    assert_eq!(
        write(&p, &[root.source()], &output, &reviewed, &cancel, |_| {})
            .unwrap_err()
            .code,
        "archive_changed"
    );
    let fake = plan(&p, &[root.source()], &output).unwrap();
    assert!(fake.entries[0].reason.is_some());
    assert!(write(&p, &[root.source()], &output, &fake, &cancel, |_| {}).is_err());
    p.assets.clear();
    let msg = plan(&p, &[root.source()], &output).unwrap_err().message;
    assert!(msg.contains("第 1 镜") && msg.contains("画面版本 1"));
    assert!(root.remains().is_empty());
}

// Build a small, deterministic, browser-style ZIP without calling the native
// writer. Malformed fixtures must remain possible even as validation evolves.
fn package(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut result = vec![];
    let mut index = vec![];
    for &(name, data) in files {
        let mut local = b"PK\x03\x04\x14\0\0\x08\0\0\0\0!\0".to_vec();
        local.extend(crc32fast::hash(data).to_le_bytes());
        local.extend((data.len() as u32).to_le_bytes());
        local.extend((data.len() as u32).to_le_bytes());
        local.extend((name.len() as u16).to_le_bytes());
        local.extend([0; 2]);
        index.extend(b"PK\x01\x02\x14\x03");
        index.extend(&local[4..]);
        index.extend([0; 6]);
        index.extend((0o100644u32 << 16).to_le_bytes());
        index.extend((result.len() as u32).to_le_bytes());
        index.extend(name.as_bytes());
        result.extend(local);
        result.extend(name.as_bytes());
        result.extend(data);
    }
    let n = files.len() as u16;
    let mut end = b"PK\x05\x06\0\0\0\0".to_vec();
    end.extend(n.to_le_bytes());
    end.extend(n.to_le_bytes());
    end.extend((index.len() as u32).to_le_bytes());
    end.extend((result.len() as u32).to_le_bytes());
    end.extend([0; 2]);
    result.extend(index);
    result.extend(end);
    result
}

fn browser_project() -> (Vec<u8>, Vec<u8>) {
    let mut p = Project::new("夜航 🎥", "16:9", "25");
    let mut a = asset("unused", Path::new(STILL), AssetKind::Image);
    a.thumbnail_path = Some(STILL.into());
    p.assets.push(a);
    (
        serde_json::to_vec(&p).unwrap(),
        fs::read(sample("rail.png")).unwrap(),
    )
}

#[test]
fn opening_a_browser_package_keeps_unused_bin_records_exact_manifest_and_save_protection() {
    let root = Temp::new();
    let (doc, png) = browser_project();
    let raw = package(&[(MANIFEST, &doc), (STILL, &png)]);
    let path = root.archive();
    fs::write(&path, &raw).unwrap();
    let first = root.output().join("Vedia - 夜航 🎥");
    fs::create_dir(&first).unwrap();
    fs::write(first.join("keep"), b"existing").unwrap();
    let cancel = AtomicBool::new(false);
    for i in [2, 3] {
        let mut opened = open(&path, &root.output(), &cancel, |_| {}).unwrap();
        assert_eq!(
            opened.path,
            root.output()
                .join(format!("Vedia - 夜航 🎥 ({i})"))
                .join(MANIFEST)
        );
        assert_eq!(fs::read(&opened.path).unwrap(), doc);
        let a = &opened.project.assets[0];
        assert_eq!(a.id, "unused");
        assert_eq!(a.thumbnail_path.as_deref(), Some(a.source_path.as_str()));
        assert_eq!(fs::read(&a.source_path).unwrap(), png);
        if i == 2 {
            let mut external = doc.clone();
            external.push(b'\n');
            fs::write(&opened.path, &external).unwrap();
            assert_eq!(
                save_project_file(&opened.path, &mut opened.project)
                    .unwrap_err()
                    .code,
                "project_changed"
            );
            assert_eq!(fs::read(opened.path).unwrap(), external);
        } else {
            save_project_file(&opened.path, &mut opened.project).unwrap();
            save_project_file(&opened.path, &mut opened.project).unwrap();
        }
    }
    assert_eq!(fs::read(first.join("keep")).unwrap(), b"existing");
    assert_eq!(fs::read(path).unwrap(), raw);
}

#[test]
fn reject_bad_headers_crc_hidden_bytes_attributes_and_offsets_before_publishing() {
    let root = Temp::new();
    let (doc, png) = browser_project();
    let raw = package(&[(MANIFEST, &doc), (STILL, &png)]);
    let media = 30 + MANIFEST.len() + doc.len();
    let index = media + 30 + STILL.len() + png.len();
    let second = index + 46 + MANIFEST.len();
    let end = raw.len() - 22;
    for (at, bytes) in [
        (0, b"XX".as_slice()),
        (30, b"not"),
        (media + 6, b"\x01"),
        (media + 30, b"-"),
        (index, b"XX"),
        (second + 6, b"\x2d"), // Zip64
        (second + 8, b"\x01"),
        (second + 8, b"\x08"), // encryption or descriptor
        (second + 8, b"\0\0"),
        (second + 10, b"\x08"), // missing UTF-8, compression
        (second + 20, b"\0\0\0\0"),
        (second + 28, b"\x01\x02"), // unequal or too long
        (second + 30, b"\x01"),
        (second + 32, b"\x01"),
        (second + 34, b"\x01"),
        (second + 38, b"\x10"),
        (second + 39, b"\x04"), // directory or reparse point
        (second + 40, b"\xed\x81"),
        (second + 40, b"\xa4\xa1"), // executable or symlink
        (second + 42, b"\0\0\0\0"),
        (second + 46, b"\xff"), // overlap, invalid UTF-8
        (end, b"XX"),
        (end + 4, b"\x01"),
        (end + 8, b"\x01"),
        (end + 20, b"\x01"),
        (end + 12, b"\xff\xff\xff\xff"),
        (end + 16, b"\xff\xff\xff\xff"),
    ] {
        let mut bad = raw.clone();
        assert_ne!(&bad[at..at + bytes.len()], bytes);
        bad[at..at + bytes.len()].copy_from_slice(bytes);
        root.reject(&bad);
    }
    for at in [media - 1, index - 1] {
        let mut corrupt = raw.clone();
        corrupt[at] ^= 1;
        assert!(root.reject(&corrupt).contains("CRC32"));
    }
    root.reject(&raw[..end]);
    root.reject(&[raw.as_slice(), b"hidden"].concat());
    let mut gap = raw;
    gap.insert(index, 0x44);
    gap[end + 17..end + 21].copy_from_slice(&((index + 1) as u32).to_le_bytes());
    assert!(root.reject(&gap).contains("目录"));
}

#[test]
fn reject_path_aliases_undeclared_files_and_manifest_mismatches() {
    let root = Temp::new();
    let (doc, png) = browser_project();
    for extra in [
        "media/../outside.png",
        "media/x\\escape.png",
        "media/http:evil.png",
        "media/%2e%2e/y.png",
        "media/ＬＰＴ１ .png",
        "media/\u{200d}.env.png",
        "media/a/.. /x.png",
        "media/run.svg",
        "media/unknown.png",
        STILL,
        "media/素材/灯光 🎥\u{fe0f}.PNG",
        "media/素材/灯光 🎥.png/x.png",
        MANIFEST,
    ] {
        root.reject(&package(&[(MANIFEST, &doc), (STILL, &png), (extra, &png)]));
    }
    let body: Value = serde_json::from_slice(&doc).unwrap();
    for (pointer, value) in [
        ("/schema_version", json!(7)),
        ("/id", json!("\u{feff}")),
        ("/created_at", json!("2016-12-31T23:59:60Z")),
        ("/settings/fps", json!("1/0")),
        ("/assets/0/source_path", json!("/private/tmp/other.png")),
        (
            "/assets/0/thumbnail_path",
            json!("file:///private/secret.png"),
        ),
        ("/assets/0/thumbnail_path", json!("media/missing.png")),
        ("/assets/0/source_path", json!("media/素材/灯光 🎥.PNG")),
        ("/assets/0/kind", json!("video")),
        ("/assets/0/file_name", json!("\u{feff}")),
        ("/episodes/0/number", json!(0)),
        ("/updated_at", json!("not-a-date")),
    ] {
        let mut bad = body.clone();
        *bad.pointer_mut(pointer).unwrap() = value;
        root.reject(&package(&[
            (MANIFEST, &serde_json::to_vec(&bad).unwrap()),
            (STILL, &png),
        ]));
    }
    root.reject(&package(&[(MANIFEST, &doc)]));
    root.reject(&package(&[(STILL, &png)]));
    root.reject(&package(&[(MANIFEST, &doc), (STILL, b"<svg></svg>")]));
    root.reject(&package(&[(MANIFEST, &doc), (STILL, b"")]));
    let nested = format!(
        r#"{{"other":{}0{},{}"#,
        "[".repeat(128),
        "]".repeat(128),
        std::str::from_utf8(&doc[1..]).unwrap()
    );
    assert!(root
        .reject(&package(&[(MANIFEST, nested.as_bytes()), (STILL, &png)]))
        .contains("嵌套"));
    for prefix in [b"\xef\xbb\xbf".as_slice(), b"\xff\xfe", b"\xf0\x80\x80\x80"] {
        let bad = [prefix, &doc].concat();
        assert!(root
            .reject(&package(&[(MANIFEST, &bad), (STILL, &png)]))
            .contains("UTF-8"));
    }
}

#[test]
fn cancellation_and_late_collisions_leave_original_and_existing_targets_alone() {
    let root = Temp::new();
    let mut project = still(&root);
    // Force cancellation during a member rather than just between files.
    let file = fs::OpenOptions::new()
        .write(true)
        .open(&project.assets[0].source_path)
        .unwrap();
    file.set_len(3 * 1024 * 1024).unwrap();
    drop(file);
    let reviewed = plan(&project, &[root.source()], &root.output()).unwrap();
    let cancel = AtomicBool::new(false);
    let run = |p: &Project, check: &mut dyn FnMut(Progress)| {
        write(
            p,
            &[root.source()],
            &root.output(),
            &reviewed,
            &cancel,
            check,
        )
    };
    let err = run(&project, &mut |e| {
        assert!(e.bytes < e.total);
        cancel.store(true, Ordering::Release);
    })
    .unwrap_err();
    assert_eq!(err.code, "cancelled");
    assert!(root.remains().is_empty());
    cancel.store(false, Ordering::Release);
    let err = run(&project, &mut |_| {
        if !reviewed.folder.exists() {
            fs::write(&reviewed.folder, b"external").unwrap();
        }
    })
    .unwrap_err();
    assert_eq!(err.code, "archive_changed");
    assert_eq!(
        root.remains().as_slice(),
        std::slice::from_ref(&reviewed.folder)
    );
    assert_eq!(fs::read(&reviewed.folder).unwrap(), b"external");
    let next = plan(&project, &[root.source()], &root.output()).unwrap();
    assert_eq!(
        next.folder,
        root.output().join("Vedia - 夜_航 (2).vedia.zip")
    );
    let saved = write(
        &project,
        &[root.source()],
        &root.output(),
        &next,
        &cancel,
        |_| {},
    )
    .unwrap();
    assert_eq!(fs::metadata(&saved.path).unwrap().len(), next.bytes);
    let before = fs::read(&saved.path).unwrap();
    let err = open(&saved.path, &root.output(), &cancel, |p| {
        if p.name != MANIFEST {
            assert!(p.bytes < p.total);
            cancel.store(true, Ordering::Release);
        }
    })
    .unwrap_err();
    assert_eq!(err.code, "cancelled");
    assert_eq!(root.remains().len(), 2);
    cancel.store(false, Ordering::Release);
    let folder = root.output().join("Vedia - 夜_航");
    open(&saved.path, &root.output(), &cancel, |p| {
        if p.name != MANIFEST && !folder.exists() {
            fs::create_dir(&folder).unwrap();
        }
    })
    .unwrap_err();
    assert!(fs::read_dir(folder).unwrap().next().is_none());
    assert_eq!(fs::read(&saved.path).unwrap(), before);
    assert_eq!(root.remains().len(), 3);
    project.assets[0].duration_us = 2_000_000;
    let final_review = plan(&project, &[root.source()], &root.output()).unwrap();
    let mut touched = false;
    let err = write(
        &project,
        &[root.source()],
        &root.output(),
        &final_review,
        &cancel,
        |_| {
            if !touched {
                touched = true;
                fs::copy(sample("tick.png"), &project.assets[0].source_path).unwrap();
            }
        },
    )
    .unwrap_err();
    assert!(touched && !err.message.is_empty());
    assert_eq!(root.remains().len(), 3);
}

#[cfg(unix)]
#[test]
fn skip_symlinks_in_sources_packages_and_destinations() {
    use std::os::unix::fs::symlink;
    let root = Temp::new();
    let mut p = still(&root);
    let fake = root.source().join("linked.png");
    symlink(&p.assets[0].source_path, &fake).unwrap();
    p.assets[0].source_path = fake.to_str().unwrap().to_owned();
    let reviewed = plan(&p, &[root.source()], &root.output()).unwrap();
    assert!(reviewed.entries[0]
        .reason
        .as_ref()
        .unwrap()
        .contains("链接"));
    let target = root.0.join("linked-folder");
    symlink(root.output(), &target).unwrap();
    assert!(plan(&p, &[root.source()], &target).is_err());
    let (doc, png) = browser_project();
    fs::write(root.archive(), package(&[(MANIFEST, &doc), (STILL, &png)])).unwrap();
    let other = root.0.join("linked.vedia.zip");
    symlink(root.archive(), &other).unwrap();
    let cancel = AtomicBool::new(false);
    assert!(open(&other, &root.output(), &cancel, |_| {}).is_err());
    assert!(open(&root.archive(), &target, &cancel, |_| {}).is_err());
    assert!(root.remains().is_empty());
}

#[test]
fn simultaneous_writers_cannot_replace_a_package_or_an_extracted_project() {
    use std::sync::Barrier;
    let root = Temp::new();
    let p = still(&root);
    let cancel = AtomicBool::new(false);
    let reviewed = plan(&p, &[root.source()], &root.output()).unwrap();
    let gate = Barrier::new(2);
    let checkpoint = |e: Progress| {
        if e.name != MANIFEST {
            gate.wait();
        }
    };
    // Both workers have passed preflight and own a different staging
    // directory before either can commit its single, small media member.
    std::thread::scope(|scope| {
        let pack = || {
            write(
                &p,
                &[root.source()],
                &root.output(),
                &reviewed,
                &cancel,
                checkpoint,
            )
        };
        let (a, b) = (scope.spawn(pack), scope.spawn(pack));
        assert_ne!(a.join().unwrap().is_ok(), b.join().unwrap().is_ok());
        assert_eq!(root.remains().len(), 1);
        let unpack = || open(&reviewed.folder, &root.output(), &cancel, checkpoint);
        let (a, b) = (scope.spawn(unpack), scope.spawn(unpack));
        let outcomes = [a.join().unwrap(), b.join().unwrap()];
        assert_eq!(outcomes.iter().filter(|r| r.is_ok()).count(), 1);
        let loaded = outcomes.into_iter().find_map(Result::ok).unwrap();
        assert_eq!(
            fs::read(&loaded.project.assets[0].source_path).unwrap(),
            fs::read(&p.assets[0].source_path).unwrap()
        );
        assert_eq!(root.remains().len(), 2);
    });
}

#[test]
fn empty_timeline_needs_no_source_directory_and_packs_only_the_manifest() {
    let root = Temp::new();
    let p = Project::new("只有脚本", "9:16", "25");
    let cancel = AtomicBool::new(false);
    let review = plan(&p, &[], &root.output()).unwrap();
    let package = write(&p, &[], &root.output(), &review, &cancel, |_| {}).unwrap();
    assert_eq!(fs::metadata(&package.path).unwrap().len(), review.bytes);
    let opened = open(&package.path, &root.output(), &cancel, |_| {}).unwrap();
    assert_eq!(
        serde_json::to_value(opened.project).unwrap(),
        serde_json::to_value(p).unwrap()
    );
    assert_eq!(
        fs::read_dir(opened.path.parent().unwrap()).unwrap().count(),
        1
    );
}

#[test]
fn waveform_spans_the_full_source_and_preserves_opposite_polarity_channels() {
    let root = Temp::new();
    // 125 seconds of stereo at 8 kHz with signal only in the final second.
    let mut audio = b"RIFF".to_vec();
    let len = 125 * 8000 * 4u32;
    audio.extend((36 + len).to_le_bytes());
    audio.extend(b"WAVEfmt ");
    audio.extend(16u32.to_le_bytes());
    audio.extend([1, 0, 2, 0]);
    audio.extend(8000u32.to_le_bytes());
    audio.extend(32000u32.to_le_bytes());
    audio.extend([4, 0, 16, 0]);
    audio.extend(b"data");
    audio.extend(len.to_le_bytes());
    audio.resize(44 + len as usize - 32000, 0);
    for _ in 0..8000 {
        audio.extend(24000i16.to_le_bytes());
        audio.extend((-24000i16).to_le_bytes());
    }
    let source = root.source().join("终点.wav");
    fs::write(&source, audio).unwrap();
    let mut p = Project::new("长配音", "9:16", "25");
    let mut track = asset("voice", &source, AssetKind::Audio);
    track.duration_us = 125_000_000;
    p.assets.push(track);
    p.episodes[0].scenes[0].shots[0]
        .voice_takes
        .push(take("voice", 750_000));
    let cancel = AtomicBool::new(false);
    let review = plan(&p, &[root.source()], &root.output()).unwrap();
    let package = write(
        &p,
        &[root.source()],
        &root.output(),
        &review,
        &cancel,
        |_| {},
    )
    .unwrap();
    let opened = open(&package.path, &root.output(), &cancel, |_| {}).unwrap();
    let thumbnail = opened.project.assets[0].thumbnail_path.as_ref().unwrap();
    let bytes = fs::read(thumbnail).unwrap();
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes))
        .read_info()
        .unwrap();
    assert_eq!(decoder.info().size(), (1600, 64));
    assert_eq!(decoder.info().color_type, png::ColorType::GrayscaleAlpha);
    let mut pixels = vec![0; decoder.output_buffer_size().unwrap()];
    decoder.next_frame(&mut pixels).unwrap();
    let visible = |x: usize| {
        pixels
            .chunks(3200)
            .filter(|row| row[2 * x + 1] != 0)
            .count()
    };
    assert_eq!(visible(10), 2);
    assert_eq!(visible(1500), 2);
    assert!(visible(1598) >= 48);
}

#[cfg(unix)]
#[test]
fn directory_aliases_cannot_replace_selected_or_private_folders() {
    use std::os::unix::fs::symlink;
    let root = Temp::new();
    let target = root.0.join("alias");
    symlink(root.output(), &target).unwrap();
    let p = still(&root);
    for alias in [target.clone(), target.join(""), target.join(".")] {
        assert!(
            plan(&p, &[root.source()], &alias).is_err(),
            "accepted {alias:?}"
        );
    }
}

#[cfg(unix)]
#[test]
fn replaced_private_folder_is_not_published_as_a_symlink() {
    use std::os::unix::fs::symlink;
    let root = Temp::new();
    let (doc, png) = browser_project();
    fs::write(root.archive(), package(&[(MANIFEST, &doc), (STILL, &png)])).unwrap();
    let moved = root.0.join("moved");
    let result = open(
        &root.archive(),
        &root.output(),
        &AtomicBool::new(false),
        |e| {
            if e.name == STILL && !moved.exists() {
                let staged = root.remains().pop().unwrap();
                fs::rename(&staged, &moved).unwrap();
                symlink(&moved, &staged).unwrap();
            }
        },
    );
    assert!(result.is_err(), "a substituted symlink was published");
    assert!(!root.output().join("Vedia - 夜航 🎥").exists());
    assert_eq!(fs::read(moved.join(STILL)).unwrap(), png);
    assert!(!moved.join(MANIFEST).exists());
}

#[test]
fn cancelling_on_the_completion_event_never_unpublishes_a_transferred_project() {
    let root = Temp::new();
    let project = Project::new("交接", "16:9", "25");
    let review = plan(&project, &[], &root.output()).unwrap();
    let cancel = AtomicBool::new(false);
    let stop = |event: Progress| {
        if event.bytes == event.total {
            cancel.store(true, Ordering::Release);
        }
    };
    let package = write(&project, &[], &root.output(), &review, &cancel, stop).unwrap();
    assert!(cancel.swap(false, Ordering::AcqRel));
    let opened = open(&package.path, &root.output(), &cancel, stop).unwrap();
    assert!(cancel.load(Ordering::Acquire));
    assert_eq!(load_project_file(&opened.path).unwrap().id, project.id);
    assert!(package.path.is_file());
    assert_eq!(root.remains().len(), 2);
}
