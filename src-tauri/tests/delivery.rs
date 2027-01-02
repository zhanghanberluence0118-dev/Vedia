//! A successful encode must still yield to the user's original files and
//! any destination that changed while the encoder was running.
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};
use vedia_lib::{
    media::{export_mp4, render_mp4},
    model::{Asset, AssetKind, Project},
    timeutil::new_id,
};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("Vedia 成片 {}", new_id()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn captions() -> Project {
    let mut p = Project::new("字幕交付", "16:9", "25");
    p.settings.width = 320;
    p.settings.height = 180;
    let shot = &mut p.episodes[0].scenes[0].shots[0];
    shot.fallback_duration_us = 2_000_000;
    shot.subtitle_enabled = true;
    shot.dialogue_text = "下一站，下车。".into();
    p
}

#[test]
fn real_export_preserves_a_late_replacement_new_file_or_removal() {
    for (existing, removed) in [(true, false), (false, false), (true, true)] {
        let root = Temp::new();
        let out = root.0.join("交付.mp4");
        if existing {
            fs::write(&out, b"existing").unwrap();
        }
        let srt = out.with_extension("srt");
        fs::write(&srt, "人工校对").unwrap();
        let changed = AtomicBool::new(false);
        let cancel = AtomicBool::new(false);
        let error = render_mp4(&captions(), &out, &cancel, |pct| {
            if pct == 100 || changed.swap(true, Ordering::AcqRel) {
                return;
            }
            if removed {
                fs::remove_file(&out).unwrap();
            } else {
                // Same byte count as the original, but different content.
                fs::write(&out, b"external").unwrap();
            }
        })
        .unwrap_err();
        assert!(changed.load(Ordering::Acquire));
        assert_eq!(error.code, "output_changed");
        if removed {
            assert!(!out.exists());
        } else {
            assert_eq!(fs::read(&out).unwrap(), b"external");
        }
        assert_eq!(fs::read_to_string(srt).unwrap(), "人工校对");
        assert_eq!(
            root.0.read_dir().unwrap().count(),
            if removed { 1 } else { 2 }
        );
    }
}

#[test]
fn real_replacement_publishes_one_new_subtitle_and_keeps_the_reviewed_one() {
    let root = Temp::new();
    let out = root.0.join("最终版.mp4");
    let srt = out.with_extension("srt");
    fs::write(&out, b"earlier delivery").unwrap();
    fs::write(&srt, "校对版").unwrap();
    let result = export_mp4(&captions(), &out).unwrap();
    let subtitle = root.0.join("最终版 (1).srt");
    assert_eq!(PathBuf::from(result.srt_path.unwrap()), subtitle);
    assert_eq!(fs::read_to_string(srt).unwrap(), "校对版");
    assert!(fs::read_to_string(subtitle)
        .unwrap()
        .contains("下一站，下车。"));
    assert_eq!(&fs::read(out).unwrap()[4..8], b"ftyp");
    assert_eq!(root.0.read_dir().unwrap().count(), 3);
}

#[test]
fn offline_sources_and_thumbnails_still_own_their_names() {
    let root = Temp::new();
    let out = root.0.join("外接盘.mp4");
    let thumb = root.0.join("预览.mp4");
    fs::write(&thumb, b"thumbnail").unwrap();
    let mut project = captions();
    project.assets.push(Asset {
        id: new_id(),
        file_name: "外接盘.mp4".into(),
        source_path: out.to_string_lossy().into_owned(),
        thumbnail_path: Some(thumb.to_string_lossy().into_owned()),
        origin: None,
        kind: AssetKind::Video,
        width: None,
        height: None,
        duration_us: 2_000_000,
        has_audio: false,
    });
    for file in [&out, &thumb] {
        assert_eq!(
            export_mp4(&project, file).unwrap_err().code,
            "source_conflict"
        );
    }
    assert!(!out.exists());
    assert_eq!(fs::read(&thumb).unwrap(), b"thumbnail");
    #[cfg(unix)]
    {
        let alias = root.0.join("硬链接.mp4");
        fs::hard_link(&thumb, &alias).unwrap();
        assert_eq!(
            export_mp4(&project, &alias).unwrap_err().code,
            "source_conflict"
        );
        assert_eq!(fs::read(alias).unwrap(), b"thumbnail");
    }
}

#[cfg(unix)]
#[test]
fn links_and_read_only_files_are_not_export_destinations() {
    use std::os::unix::fs::symlink;
    let root = Temp::new();
    let out = root.0.join("已交付.mp4");
    let alias = root.0.join("链接.mp4");
    fs::write(&out, b"locked").unwrap();
    symlink(&out, &alias).unwrap();
    let original = out.metadata().unwrap().permissions();
    let mut locked = original.clone();
    locked.set_readonly(true);
    fs::set_permissions(&out, locked).unwrap();
    for file in [&out, &alias] {
        assert_eq!(
            export_mp4(&captions(), file).unwrap_err().code,
            "invalid_output"
        );
    }
    fs::set_permissions(&out, original).unwrap();
    assert_eq!(fs::read(&out).unwrap(), b"locked");
    assert!(alias.is_symlink());
    assert_eq!(root.0.read_dir().unwrap().count(), 2);
}

#[test]
fn cancellation_before_and_after_movie_publication_has_one_consistent_result() {
    for after in [false, true] {
        let root = Temp::new();
        let out = root.0.join("交付.mp4");
        fs::write(&out, b"reviewed").unwrap();
        let cancel = AtomicBool::new(false);
        let result = render_mp4(&captions(), &out, &cancel, |percent| {
            if (percent == 100) == after {
                cancel.store(true, Ordering::Release);
            }
        });
        assert!(cancel.load(Ordering::Acquire));
        if after {
            let sidecar = result.unwrap().srt_path.unwrap();
            assert_eq!(&fs::read(out).unwrap()[4..8], b"ftyp");
            assert!(fs::read_to_string(sidecar)
                .unwrap()
                .contains("下一站，下车。"));
            assert_eq!(root.0.read_dir().unwrap().count(), 2);
        } else {
            assert_eq!(result.unwrap_err().code, "cancelled");
            assert_eq!(fs::read(out).unwrap(), b"reviewed");
            assert_eq!(root.0.read_dir().unwrap().count(), 1);
        }
    }
}
