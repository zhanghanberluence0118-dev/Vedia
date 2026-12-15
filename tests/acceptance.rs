use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use vedia::editor::{Editor, ShotPatch};
use vedia::export::build_export_plan;
use vedia::model::{parse_project_json, AudioMode, DurationStatus, TrackKind};
use vedia::preview::write_frame;
use vedia::probe::{ffprobe_args, probe_file};
use vedia::source::{submit_generation_task, AssetSource, GenerationTaskRequest};
use vedia::timeline::{picture_timeline_end, PlaceRequest};

struct Keep(PathBuf);
impl Drop for Keep {
    fn drop(&mut self) {
        if std::env::var("VEDIA_KEEP_TEST").is_err() {
            let _ = fs::remove_dir_all(&self.0);
        } else {
            eprintln!("kept {}", self.0.display());
        }
    }
}

fn ff_to(args: &[&str], output: &Path) {
    let mut all: Vec<&str> = args.to_vec();
    let path = output.to_string_lossy().to_string();
    all.push(path.as_str());
    let result = Command::new("ffmpeg").args(&all).output().expect("ffmpeg");
    assert!(
        result.status.success(),
        "ffmpeg {}\n{}",
        all.join(" "),
        String::from_utf8_lossy(&result.stderr)
    );
}

fn sample(path: &Path, ss: &str, x: u32, y: u32) -> [u8; 3] {
    // 1x1 crop collapses on yuv420. Take a 2x2 block and scale it to one pixel.
    let filter = format!("crop=2:2:{x}:{y},scale=1:1:flags=neighbor");
    let output = Command::new("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(path)
        .args([
            "-ss",
            ss,
            "-frames:v",
            "1",
            "-vf",
            &filter,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "sample {} @ {ss}: {}",
        path.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stdout.len() >= 3,
        "bytes {} stderr {}",
        output.stdout.len(),
        String::from_utf8_lossy(&output.stderr)
    );
    [output.stdout[0], output.stdout[1], output.stdout[2]]
}

fn assert_red(px: [u8; 3]) {
    assert!(
        px[0] > px[1] + 80 && px[0] > px[2] + 80 && px[0] > 120,
        "{px:?}"
    );
}
fn assert_blue(px: [u8; 3]) {
    assert!(
        px[2] > px[0] + 80 && px[2] > px[1] + 40 && px[2] > 120,
        "{px:?}"
    );
}
fn assert_green(px: [u8; 3]) {
    assert!(
        px[1] > px[0] + 80 && px[1] > px[2] + 80 && px[1] > 120,
        "{px:?}"
    );
}
fn assert_black(px: [u8; 3]) {
    assert!(px[0] < 40 && px[1] < 40 && px[2] < 40, "{px:?}");
}

fn mean_volume(path: &Path, ss: &str) -> f64 {
    let output = Command::new("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-ss", ss, "-t", "0.4", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"])
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stderr);
    let line = text
        .lines()
        .find(|line| line.contains("mean_volume"))
        .unwrap_or_else(|| panic!("{text}"));
    line.split("mean_volume:")
        .nth(1)
        .unwrap()
        .split("dB")
        .next()
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

fn near(actual: i64, expected: i64, tol: i64) -> bool {
    (actual - expected).abs() <= tol
}

#[test]
fn ffprobe_path_is_one_argument() {
    let args = ffprobe_args(Path::new("素材 with space/A 镜头1.mp4"));
    assert!(args.iter().any(|arg| arg == "素材 with space/A 镜头1.mp4"));
}

#[test]
fn phase1_import_timeline_preview_export() {
    assert!(Command::new("ffmpeg")
        .arg("-version")
        .output()
        .unwrap()
        .status
        .success());
    assert!(Command::new("ffprobe")
        .arg("-version")
        .output()
        .unwrap()
        .status
        .success());
    let root = std::env::temp_dir().join(format!("vedia-acc-{}", std::process::id()));
    let _keep = Keep(root.clone());
    let _ = fs::remove_dir_all(&root);
    let bin = root.join("素材 with space");
    fs::create_dir_all(&bin).unwrap();
    let a_src = bin.join("A 镜头1.mp4");
    let b_src = bin.join("B.mp4");
    let c_src = bin.join("C.mp4");
    let voice_src = bin.join("voice.wav");
    let image_src = bin.join("still.png");
    ff_to(
        &[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=1920x1080:r=25:d=8",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=8",
            "-shortest",
            "-c:v",
            "mpeg4",
            "-q:v",
            "5",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
        ],
        &a_src,
    );
    ff_to(
        &[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=1080x1920:r=30:d=6",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=880:sample_rate=48000:duration=6",
            "-shortest",
            "-c:v",
            "mpeg4",
            "-q:v",
            "5",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
        ],
        &b_src,
    );
    ff_to(
        &[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=green:s=1280x720:r=24:d=5",
            "-an",
            "-c:v",
            "mpeg4",
            "-q:v",
            "5",
            "-pix_fmt",
            "yuv420p",
        ],
        &c_src,
    );
    ff_to(
        &[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=4",
            "-c:a",
            "pcm_s16le",
        ],
        &voice_src,
    );
    ff_to(
        &[
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=white:s=320x240:d=1",
            "-frames:v",
            "1",
        ],
        &image_src,
    );
    fs::write(bin.join("bad.mp4"), b"this is not media").unwrap();
    fs::write(bin.join("nope.gif"), b"GIF89a").unwrap();

    let mut editor = Editor::create(&root.join("projects"), "验收短剧", "16:9", "25/1").unwrap();
    let ep1 = editor.active_episode_id().unwrap().to_string();
    let bad = editor
        .import_path(&bin.join("bad.mp4"), AssetSource::LocalImport)
        .unwrap_err();
    assert_eq!(bad.code, "probe_failed");
    assert!(editor.project.assets.is_empty());
    let gif = editor
        .import_path(&bin.join("nope.gif"), AssetSource::LocalImport)
        .unwrap_err();
    assert_eq!(gif.code, "unsupported_extension");

    let a = editor
        .import_path(&a_src, AssetSource::LocalImport)
        .unwrap();
    let b = editor
        .import_path(&b_src, AssetSource::LocalImport)
        .unwrap();
    let c = editor
        .import_path(&c_src, AssetSource::LocalImport)
        .unwrap();
    let voice = editor
        .import_path(&voice_src, AssetSource::LocalImport)
        .unwrap();
    let image = editor
        .import_path(&image_src, AssetSource::LocalImport)
        .unwrap();
    assert!(!a.reused && !b.reused && !c.reused);
    let again = editor
        .import_path(&a_src, AssetSource::LocalImport)
        .unwrap();
    assert!(again.reused);
    assert_eq!(again.asset_id, a.asset_id);
    assert_eq!(editor.project.assets.len(), 5);

    {
    let asset_a = editor.project.asset(&a.asset_id).unwrap();
    assert!(asset_a.relative_path.starts_with("media/"));
    assert!(editor.dir.join(&asset_a.relative_path).is_file());
    assert_ne!(
        editor
            .dir
            .join(&asset_a.relative_path)
            .canonicalize()
            .unwrap(),
        a_src.canonicalize().unwrap()
    );
    assert_eq!(asset_a.source, AssetSource::LocalImport);
    assert!(asset_a.external_provider.is_none());
    assert!(asset_a.external_job_id.is_none());
    assert!(asset_a.external_asset_id.is_none());
    let probe = asset_a.probe.as_ref().unwrap();
    assert!(near(probe.duration_us.unwrap(), 8_000_000, 20_000));
    assert_eq!((probe.width, probe.height), (Some(1920), Some(1080)));
    assert_eq!(probe.frame_rate.as_deref(), Some("25/1"));
    assert!(probe.has_audio);
    assert_eq!(
        asset_a.derived.thumbnail_status,
        vedia::model::DerivedStatus::Pending,
        "导入应先返回，不等缩略图"
    );
    assert_eq!(
        asset_a.derived.waveform_status,
        vedia::model::DerivedStatus::Pending
    );
    assert_eq!(
        asset_a.derived.proxy_status,
        vedia::model::DerivedStatus::Pending
    );
    assert!(editor.dir.join(&asset_a.relative_path).is_file());
    assert!(asset_a.derived.proxy.is_none());
    }
    editor.finish_pending_derived().unwrap();
    let asset_a = editor.project.asset(&a.asset_id).unwrap();
    assert_eq!(
        asset_a.derived.thumbnail_status,
        vedia::model::DerivedStatus::Ready
    );
    assert_eq!(
        asset_a.derived.waveform_status,
        vedia::model::DerivedStatus::Ready
    );
    assert_eq!(
        asset_a.derived.proxy_status,
        vedia::model::DerivedStatus::Ready
    );
    let proxy = editor.dir.join(asset_a.derived.proxy.as_ref().unwrap());
    assert_eq!(
        probe_file(&proxy).unwrap().video_codec.as_deref(),
        Some("vp9")
    );

    let asset_b = editor
        .project
        .asset(&b.asset_id)
        .unwrap()
        .probe
        .as_ref()
        .unwrap();
    assert!(near(asset_b.duration_us.unwrap(), 6_000_000, 20_000));
    assert_eq!((asset_b.width, asset_b.height), (Some(1080), Some(1920)));
    assert_eq!(asset_b.frame_rate.as_deref(), Some("30/1"));
    let asset_c = editor.project.asset(&c.asset_id).unwrap();
    assert!(!asset_c.probe.as_ref().unwrap().has_audio);
    assert_eq!(
        asset_c.derived.waveform_status,
        vedia::model::DerivedStatus::NotApplicable
    );
    assert_eq!(
        asset_c.derived.proxy_status,
        vedia::model::DerivedStatus::Ready
    );
    assert_eq!(
        editor.project.asset(&image.asset_id).unwrap().kind,
        vedia::model::AssetKind::Image
    );

    editor
        .place(PlaceRequest {
            asset_id: a.asset_id.clone(),
            track: TrackKind::Picture,
            timeline_start_us: None,
            source_in_us: Some(1_000_000),
            source_out_us: Some(5_000_000),
        })
        .unwrap();
    assert!(editor.can_undo());
    editor.undo().unwrap();
    assert!(editor.project.episodes[0]
        .tracks
        .iter()
        .all(|t| t.clips.is_empty()));
    editor.redo().unwrap();

    editor
        .place(PlaceRequest {
            asset_id: b.asset_id.clone(),
            track: TrackKind::Picture,
            timeline_start_us: None,
            source_in_us: Some(0),
            source_out_us: Some(3_000_000),
        })
        .unwrap();
    editor
        .place(PlaceRequest {
            asset_id: c.asset_id.clone(),
            track: TrackKind::Picture,
            timeline_start_us: None,
            source_in_us: Some(1_000_000),
            source_out_us: Some(4_000_000),
        })
        .unwrap();
    let picture = editor.project.episodes[0]
        .track(TrackKind::Picture)
        .unwrap();
    assert_eq!(picture.clips.len(), 3);
    assert_eq!(picture.clips[0].timeline_start_us, 0);
    assert_eq!(picture.clips[1].timeline_start_us, 4_000_000);
    assert_eq!(picture.clips[2].timeline_start_us, 7_000_000);
    assert_eq!(
        picture_timeline_end(&editor.project.episodes[0]),
        10_000_000
    );
    let original = editor.project.episodes[0]
        .track(TrackKind::Original)
        .unwrap();
    assert_eq!(original.clips.len(), 2, "无音轨的 C 不应自动放原声");

    let b_clip = picture.clips[1].id.clone();
    editor
        .update_clip(&b_clip, Some(0), Some(2_000_000), None, None)
        .unwrap();
    let picture = editor.project.episodes[0]
        .track(TrackKind::Picture)
        .unwrap();
    assert_eq!(picture.clips[1].timeline_duration_us, 2_000_000);
    assert_eq!(picture.clips[2].timeline_start_us, 6_000_000);
    assert_eq!(picture_timeline_end(&editor.project.episodes[0]), 9_000_000);
    editor
        .update_clip(&b_clip, Some(0), Some(3_000_000), None, None)
        .unwrap();
    assert_eq!(
        picture_timeline_end(&editor.project.episodes[0]),
        10_000_000
    );

    let before = serde_json::to_string(&editor.project).unwrap();
    let err = editor
        .update_clip(&b_clip, Some(1_000_000), Some(1_000_000), None, None)
        .unwrap_err();
    assert_eq!(err.code, "invalid_trim");
    let duration = editor
        .project
        .asset(&b.asset_id)
        .unwrap()
        .probe
        .as_ref()
        .unwrap()
        .duration_us
        .unwrap();
    let err = editor
        .update_clip(&b_clip, Some(0), Some(duration + 5_000_000), None, None)
        .unwrap_err();
    assert_eq!(err.code, "invalid_trim");
    assert_eq!(serde_json::to_string(&editor.project).unwrap(), before);

    editor.save_file().unwrap();
    let opened = Editor::open(&editor.dir).unwrap();
    assert_eq!(opened.project, editor.project);
    let mut too_new = serde_json::from_str::<serde_json::Value>(
        &fs::read_to_string(editor.dir.join("project.json")).unwrap(),
    )
    .unwrap();
    too_new["schema_version"] = serde_json::json!(99);
    let err = parse_project_json(&too_new.to_string()).unwrap_err();
    assert_eq!(err.code, "schema_too_new");

    let gen = submit_generation_task(GenerationTaskRequest {
        shot_id: "x".into(),
        slot: "picture".into(),
        prompt: "night street".into(),
        provider: Some("none".into()),
        external_job_id: None,
    })
    .unwrap_err();
    assert_eq!(gen.code, "generation_not_connected");

    let ep2 = editor.add_episode("版本试验").unwrap();
    let scene = editor
        .project
        .episodes
        .iter()
        .find(|ep| ep.id == ep2)
        .unwrap()
        .scenes[0]
        .id
        .clone();
    let shot = editor.add_shot(&scene, "第一镜").unwrap();
    let shot_id = shot.clone();
    let picture_v1 = editor
        .add_version(
            &shot_id,
            vedia::model::SlotName::Picture,
            &a.asset_id,
            Some(0),
            Some(2_000_000),
        )
        .unwrap();
    let picture_v2 = editor
        .add_version(
            &shot_id,
            vedia::model::SlotName::Picture,
            &b.asset_id,
            Some(0),
            None,
        )
        .unwrap();
    editor
        .add_version(
            &shot_id,
            vedia::model::SlotName::Voice,
            &voice.asset_id,
            Some(0),
            None,
        )
        .unwrap();
    editor
        .set_current_version(&shot_id, vedia::model::SlotName::Picture, &picture_v1)
        .unwrap();
    let versions_before = editor
        .project
        .shot(&shot_id)
        .unwrap()
        .slots
        .picture
        .versions
        .len();
    editor
        .set_current_version(&shot_id, vedia::model::SlotName::Picture, &picture_v2)
        .unwrap();
    assert_eq!(
        editor
            .project
            .shot(&shot_id)
            .unwrap()
            .slots
            .picture
            .versions
            .len(),
        versions_before
    );
    assert_eq!(editor.project.shot(&shot_id).unwrap().id, shot_id);
    editor
        .set_current_version(&shot_id, vedia::model::SlotName::Picture, &picture_v1)
        .unwrap();
    let shot_clone = editor.project.shot(&shot_id).unwrap().clone();
    let timing = vedia::timeline::shot_timing(&editor.project, &shot_clone);
    assert!(near(timing.voice_us.unwrap(), 4_000_000, 20_000));
    assert!(near(timing.picture_us.unwrap(), 2_000_000, 2_000));
    assert_eq!(timing.status, DurationStatus::NeedsConfirm);
    assert!(timing.warning.as_ref().unwrap().contains("时长不一致"));
    editor
        .update_shot(
            &shot_id,
            ShotPatch {
                title: None,
                picture_description: None,
                dialogue_text: Some("你好，镜头".into()),
                audio_mode: Some(AudioMode::Narration),
                duration_locked: Some(true),
                manual_duration_us: Some(3_000_000),
            },
        )
        .unwrap();
    let shot_clone = editor.project.shot(&shot_id).unwrap().clone();
    let locked = vedia::timeline::shot_timing(&editor.project, &shot_clone);
    assert!(near(locked.duration_us, 3_000_000, 1_000));
    editor
        .update_shot(
            &shot_id,
            ShotPatch {
                title: None,
                picture_description: None,
                dialogue_text: None,
                audio_mode: None,
                duration_locked: Some(false),
                manual_duration_us: None,
            },
        )
        .unwrap();
    editor.assemble().unwrap();
    let episode = editor
        .project
        .episodes
        .iter()
        .find(|ep| ep.id == ep2)
        .unwrap();
    let hold = &episode.track(TrackKind::Picture).unwrap().clips[0];
    assert!(hold.hold_last_frame);
    assert!(near(
        hold.source_out_us - hold.source_in_us,
        2_000_000,
        2_000
    ));
    assert!(near(hold.timeline_duration_us, 4_000_000, 20_000));
    assert!(episode.track(TrackKind::Voice).unwrap().clips.len() == 1);
    assert!(episode.track(TrackKind::Original).unwrap().clips.is_empty());
    let plan = build_export_plan(&editor.project, &editor.dir).unwrap();
    assert_eq!(plan.video_encoder, "mpeg4");
    assert!(plan.filter.contains("tpad=stop_mode=clone"));
    assert!(!plan.filter.contains("libx264"));
    assert!(plan
        .inputs
        .iter()
        .flat_map(|input| &input.args)
        .any(|arg| arg.contains("镜头1") && !arg.contains("sh -c")));

    let srt = bin.join("lines.srt");
    fs::write(&srt, "1\n00:00:00,500 --> 00:00:02,000\n你好，镜头\n\n").unwrap();
    let imported = editor.import_path(&srt, AssetSource::LocalImport).unwrap();
    assert_eq!(imported.cues_added, 1);
    assert!(editor.export_srt().unwrap().contains("你好，镜头"));
    let hold_out = editor.dir.join("export").join("hold.mp4");
    editor.export_video(&hold_out, None).unwrap();
    let hold_probe = probe_file(&hold_out).unwrap();
    assert!(near(hold_probe.duration_us.unwrap(), 4_000_000, 80_000));
    assert_red(sample(&hold_out, "3.2", 960, 540));

    editor.set_active_episode(&ep1).unwrap();
    for us in [500_000, 4_500_000, 7_500_000] {
        let frame = editor.dir.join("cache/frames").join(format!("{us}.jpg"));
        write_frame(&editor.project, &editor.dir, us, &frame).unwrap();
    }
    assert_red(sample(
        &editor.dir.join("cache/frames/500000.jpg"),
        "0",
        960,
        540,
    ));
    assert_blue(sample(
        &editor.dir.join("cache/frames/4500000.jpg"),
        "0",
        960,
        540,
    ));
    assert_black(sample(
        &editor.dir.join("cache/frames/4500000.jpg"),
        "0",
        8,
        540,
    ));
    assert_green(sample(
        &editor.dir.join("cache/frames/7500000.jpg"),
        "0",
        960,
        540,
    ));

    let missing = editor
        .project
        .asset(&c.asset_id)
        .unwrap()
        .relative_path
        .clone();
    let missing_path = editor.dir.join(&missing);
    let parked = missing_path.with_extension("gone");
    fs::rename(&missing_path, &parked).unwrap();
    let doomed = editor.dir.join("export").join("should-not-exist.mp4");
    let err = editor.export_video(&doomed, None).unwrap_err();
    assert_eq!(err.code, "missing_media");
    assert!(!doomed.exists());
    fs::rename(&parked, &missing_path).unwrap();

    let out = editor.dir.join("export").join("episode.mp4");
    let report = editor.export_video(&out, None).unwrap();
    assert_eq!(report.video_encoder, "mpeg4");
    assert_eq!(report.video_codec.as_deref(), Some("mpeg4"));
    assert_eq!(report.audio_codec.as_deref(), Some("aac"));
    assert!(report.has_audio);
    assert_eq!((report.width, report.height), (Some(1920), Some(1080)));
    assert_eq!(report.frame_rate.as_deref(), Some("25/1"));
    assert!(near(report.duration_us.unwrap(), 10_000_000, 80_000));
    assert_red(sample(&out, "0.5", 960, 540));
    assert_blue(sample(&out, "4.5", 960, 540));
    assert_black(sample(&out, "4.5", 8, 540));
    assert_green(sample(&out, "7.5", 960, 540));
    assert!(mean_volume(&out, "0.5") > -45.0);
    assert!(mean_volume(&out, "4.5") > -45.0);
    assert!(mean_volume(&out, "8.5") < -60.0);
}
