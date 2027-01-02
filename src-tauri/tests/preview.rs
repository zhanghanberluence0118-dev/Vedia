//! Exercise the real local media tools. Fixtures only use built-in LGPL codecs.
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::AtomicBool,
    time::{Duration, SystemTime},
};
use vedia_lib::{
    media::{analyze_mix, export_mp4, probe_asset, render_mp4_range, resolve_binary, RenderRange},
    model::{Project, Shot, Take, TakeRating},
    preview::{cache_status, PreviewJobs},
    timeutil::new_id,
};

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("Vedia 预览 {}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn ffmpeg() -> Command {
    let mut cmd = Command::new(resolve_binary("ffmpeg").expect("requires FFmpeg on PATH"));
    cmd.args(["-nostdin", "-v", "error", "-y", "-filter_threads", "1"]);
    cmd
}

fn probe(path: &Path) -> serde_json::Value {
    let result = Command::new(resolve_binary("ffprobe").unwrap())
        .args([
            "-v", "error", "-show_entries",
            "stream=codec_name,duration,pix_fmt,width,height,sample_aspect_ratio,has_b_frames,channels,color_space,color_range,color_transfer,color_primaries:frame=media_type,best_effort_timestamp_time",
            "-of", "json",
        ])
        .arg(path)
        .output()
        .unwrap();
    assert!(result.status.success());
    serde_json::from_slice(&result.stdout).unwrap()
}

fn ramp(path: &Path, seconds: u8) {
    // Give every source frame a different luminance so repeated or misplaced
    // frames are visible even if the output stream has the expected length.
    assert!(ffmpeg()
        .args([
            "-f",
            "lavfi",
            "-i",
            &format!("nullsrc=s=320x180:d={seconds}:r=24,geq=lum=16+4*N:cb=128:cr=128"),
            "-f",
            "lavfi",
            "-i",
            &format!("sine=f=440:d={seconds}:r=48000"),
            "-c:v",
            "mpeg4",
            "-q:v",
            "1",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(path)
        .status()
        .unwrap()
        .success());
}

fn episode(dir: &Path) -> Project {
    let path = dir.join("灰阶 测试.mkv");
    ramp(&path, 2);
    let source = probe_asset(&path, dir).unwrap();
    let mut project = Project::new("标记小样", "16:9", "30000/1001");
    project.settings.width = 320;
    project.settings.height = 180;
    let shots = &mut project.episodes[0].scenes[0].shots;
    shots.push(Shot::new(2, "第二镜"));
    for (shot, start) in shots.iter_mut().zip([125_000, 1_125_000]) {
        let take = Take {
            id: new_id(),
            asset_id: source.id.clone(),
            label: "原片".into(),
            trim_in_us: start,
            trim_out_us: start + 650_000,
            volume: 1.0,
            muted: false,
            rating: TakeRating::Normal,
            note: String::new(),
            created_at: String::new(),
            origin: None,
        };
        shot.dialogue_text = shot.title.clone();
        shot.active_picture_id = Some(take.id.clone());
        shot.picture_takes.push(take);
    }
    project.assets.push(source);
    project
}

fn decode_luma(path: &Path) -> Vec<u8> {
    let data = ffmpeg()
        .arg("-i")
        .arg(path)
        .args([
            "-an",
            "-vf",
            "scale=1:1,format=gray",
            "-fps_mode",
            "passthrough",
            "-f",
            "rawvideo",
            "-",
        ])
        .output()
        .unwrap();
    assert!(
        data.status.success(),
        "{}",
        String::from_utf8_lossy(&data.stderr)
    );
    data.stdout
}

// The selected pair need not carry the container's "default" flags. The
// alternate pair (yellow and silent) begins at time zero in both fixtures.
fn offset_camera(dir: &Path, name: &str, video: &str, audio: &str) -> Project {
    let path = dir.join(name);
    let status = ffmpeg()
        .args([
            "-itsoffset",
            video,
            "-f",
            "lavfi",
            "-i",
            "nullsrc=s=320x180:r=25:d=2,geq=lum=32+4*N:cb=128:cr=128",
            "-itsoffset",
            audio,
            "-f",
            "lavfi",
            "-i",
            "sine=f=430:r=48000:d=2",
            "-f",
            "lavfi",
            "-i",
            "color=c=yellow:s=320x180:r=25:d=2",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:d=2",
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "2:v",
            "-map",
            "3:a",
            "-c:v",
            "mpeg4",
            "-q:v",
            "1",
            "-threads:v",
            "1",
            "-c:a",
            "pcm_s16le",
            "-fps_mode",
            "passthrough",
            "-avoid_negative_ts",
            "disabled",
            "-disposition:v:0",
            "0",
            "-disposition:a:0",
            "0",
            "-disposition:v:1",
            "default",
            "-disposition:a:1",
            "default",
        ])
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success());
    let asset = probe_asset(&path, dir).unwrap();
    let mut project = Project::new("相机时钟", "16:9", "25");
    project.settings.width = 320;
    project.settings.height = 180;
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    let take = Take {
        id: new_id(),
        asset_id: asset.id.clone(),
        label: "现场".into(),
        trim_in_us: 0,
        trim_out_us: 1_000_000,
        volume: 1.0,
        muted: false,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
        origin: None,
    };
    shot.active_picture_id = Some(take.id.clone());
    shot.picture_takes.push(take);
    project.assets.push(asset);
    project
}

#[test]
fn a_late_picture_preserves_the_camera_clock_in_full_and_marked_renders() {
    let temp = Temp::new();
    for (name, video, audio) in [
        ("双机.mov", "0.320", "0.125"),
        ("负起点.mkv", "0.200", "-0.120"),
    ] {
        let mut project = offset_camera(&temp.0, name, video, audio);
        let take = &mut project.episodes[0].scenes[0].shots[0].picture_takes[0];
        take.muted = true;
        let full = temp.0.join(format!("{name} 整集.mp4"));
        export_mp4(&project, &full).unwrap();
        let all = decode_luma(&full);
        assert_eq!(all.len(), 25);
        // The first frame extends to the original start at 320 ms.
        assert!(
            all[..=8].iter().all(|&y| y.abs_diff(all[0]) <= 3),
            "{all:?}"
        );
        assert!(all[16] > all[0] + 24 && all[16] < 85, "{all:?}");
        let selected = temp.0.join(format!("{name} 选段.mp4"));
        render_mp4_range(
            &project,
            &selected,
            Some(RenderRange {
                start_us: 160_000,
                end_us: 680_000,
            }),
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let marked = decode_luma(&selected);
        assert_eq!(marked.len(), 13);
        assert!(marked
            .iter()
            .zip(&all[4..17])
            .all(|(a, b)| a.abs_diff(*b) <= 5));
        // A cut wholly before the first picture still has a frame to hold.
        project.episodes[0].scenes[0].shots[0].picture_takes[0].trim_out_us = 120_000;
        let held = temp.0.join(format!("{name} 片头.mp4"));
        export_mp4(&project, &held).unwrap();
        let short = decode_luma(&held);
        assert_eq!(short.len(), 3);
        assert!(short.iter().all(|&y| y.abs_diff(all[0]) <= 3));
    }
}

#[test]
fn first_camera_mic_stays_in_sync_in_proxies_renders_and_meter_readings() {
    let temp = Temp::new();
    let cancel = AtomicBool::new(false);
    let jobs = PreviewJobs::default();
    // A sub-frame delay, two late tracks, a negative container start and a
    // gap long enough to exercise the streaming whole-second silence path.
    for (name, video, audio, lead, trim) in [
        ("短延迟.mov", "0", "0.012", 12_000, 0),
        ("同期.mov", "0.320", "0.125", 125_000, 45_000),
        ("负时钟.mkv", "-0.120", "0.200", 320_000, 125_333),
        ("长延迟.mov", "0", "2.125", 2_125_000, 75_000),
    ] {
        let mut project = offset_camera(&temp.0, name, video, audio);
        let mic = lead - trim;
        let take = &mut project.episodes[0].scenes[0].shots[0].picture_takes[0];
        take.trim_in_us = trim;
        take.trim_out_us = lead + 240_000;
        if name.ends_with(".mkv") {
            // Simulate reopening on another machine without an import cache.
            let renamed = temp.0.join("异机.mkv");
            let path = &mut project.assets[0].source_path;
            fs::rename(&*path, &renamed).unwrap();
            *path = renamed.to_str().unwrap().to_owned();
        }
        let onset = |path: &Path, expected: i64| {
            let pcm = samples(path);
            let index = pcm
                .as_chunks::<2>()
                .0
                .iter()
                .position(|s| s[0].abs() > 0.02)
                .unwrap();
            let actual = index as i64 * 1_000_000 / 48_000;
            assert!(
                actual.abs_diff(expected) < 1_000,
                "{path:?} {actual} vs {expected}"
            );
        };
        let range = |start_us, end_us| Some(RenderRange { start_us, end_us });
        let lead_in = analyze_mix(&project, range(0, mic), &cancel).unwrap();
        assert_eq!((lead_in.left, lead_in.right), (0.0, 0.0));
        let middle = mic / 2 + 37;
        let window = range(middle, mic + 160_000);
        let sound = analyze_mix(&project, window, &cancel).unwrap();
        assert!(sound.left > 0.05 && sound.right > 0.05 && sound.peak_us >= mic);
        let full = temp.0.join(format!("{name} 整集.mp4"));
        export_mp4(&project, &full).unwrap();
        onset(&full, mic);
        let mark = temp.0.join(format!("{name} 选段.mp4"));
        render_mp4_range(&project, &mark, window, &cancel, |_| {}).unwrap();
        onset(&mark, mic - middle);
        let source = Path::new(&project.assets[0].source_path);
        let proxy = jobs
            .begin(new_id())
            .unwrap()
            .prepare(source, &temp.0.join("代理"), false)
            .unwrap();
        onset(&proxy.preview_path, lead);
    }
}

#[test]
fn a_partial_last_aac_packet_does_not_lengthen_the_proxy_track() {
    let temp = Temp::new();
    let path = temp.0.join("短声道.mp4");
    let status = ffmpeg()
        .args(["-f", "lavfi", "-i", "color=c=black:s=128x48:r=25:d=0.6"])
        .args(["-f", "lavfi", "-i", "sine=f=440:r=48000:d=0.2"])
        .args(["-c:v", "mpeg4", "-threads:v", "1", "-c:a", "aac"])
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success());
    // Generate from a cold path. 9,600 samples end inside a 1,024-sample
    // coded packet, which would otherwise push the track to 213 ms.
    let proxy = PreviewJobs::default()
        .begin(new_id())
        .unwrap()
        .prepare(&path, &temp.0.join("代理"), false)
        .unwrap();
    let duration = |file: &Path| {
        probe(file)["streams"][1]["duration"]
            .as_str()
            .unwrap()
            .parse::<f64>()
            .unwrap()
    };
    let original = duration(&path);
    assert!((original - 0.2).abs() < 0.001);
    assert!((duration(&proxy.preview_path) - original).abs() < 0.001);
}

#[test]
fn marked_frames_match_the_full_render_across_a_fractional_cut() {
    let temp = Temp::new();
    let project = episode(&temp.0);
    let full = temp.0.join("整集.mp4");
    export_mp4(&project, &full).unwrap();
    let all = decode_luma(&full);
    assert_eq!(all.len(), 39);
    assert!(all[18] + 20 < all[19]);
    for (start, end) in [(16, 23), (19, 20)] {
        let at = |frame: usize| (frame as i64 * 1_001_000_000 + 15_000) / 30_000;
        let file = temp.0.join(format!("选段 {start}.mp4"));
        render_mp4_range(
            &project,
            &file,
            Some(RenderRange {
                start_us: at(start),
                end_us: at(end),
            }),
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let clip = decode_luma(&file);
        assert_eq!(clip.len(), end - start);
        for (&actual, &expected) in clip.iter().zip(&all[start..end]) {
            assert!(actual.abs_diff(expected) <= 5, "{clip:?} vs {all:?}");
        }
    }
}

#[test]
fn consecutive_single_frame_shots_keep_distinct_presentation_times() {
    let temp = Temp::new();
    let mut project = episode(&temp.0);
    project.settings.fps = "10/1".into();
    let shots = &mut project.episodes[0].scenes[0].shots;
    *shots = (0..16)
        .map(|i| {
            let mut shot = Shot::new(i + 1, "单帧");
            let mut take = shots[(i % 2) as usize].picture_takes[0].clone();
            take.id = new_id();
            take.trim_out_us = take.trim_in_us + 100_000;
            shot.active_picture_id = Some(take.id.clone());
            shot.picture_takes.push(take);
            shot
        })
        .collect();
    let file = temp.0.join("闪切.mp4");
    export_mp4(&project, &file).unwrap();
    let luma = decode_luma(&file);
    assert_eq!(luma.len(), 16);
    for (i, pixel) in luma.iter().enumerate() {
        assert_eq!(*pixel > 80, i % 2 == 1, "{luma:?}");
    }
    let info = probe(&file);
    let frames = info["frames"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|f| f["media_type"] == "video");
    for (i, f) in frames.enumerate() {
        let t = f["best_effort_timestamp_time"]
            .as_str()
            .unwrap()
            .parse::<f64>()
            .unwrap();
        assert!((t - i as f64 / 10.0).abs() < 0.000_01, "{f}");
    }
}

#[test]
fn shortened_source_never_replaces_a_good_delivery_with_an_incomplete_movie() {
    let temp = Temp::new();
    let project = episode(&temp.0);
    // A file with the same name was replaced outside Vedia after probing.
    // The first shot still decodes. The second starts past the new end.
    ramp(Path::new(&project.assets[0].source_path), 1);
    let file = temp.0.join("已审成片.mp4");
    fs::write(&file, b"approved").unwrap();
    let before = fs::read_dir(&temp.0).unwrap().count();
    let error = export_mp4(&project, &file).unwrap_err();
    assert_eq!(error.code, "incomplete_video", "{error}");
    assert_eq!(fs::read(&file).unwrap(), b"approved");
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), before);
}

#[test]
fn portrait_proxy_keeps_audio_and_is_reused_by_concurrent_requests() {
    let temp = Temp::new();
    let path = temp.0.join("竖版 第一镜.mkv");
    let dir = temp.0.join("轻量预览");
    assert!(ffmpeg()
        .args([
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=1080x1920:d=0.56:r=25",
            "-f",
            "lavfi",
            "-i",
            "sine=f=500:d=0.56:r=48000",
            "-c:v",
            "mpeg4",
            "-threads:v",
            "1",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let original = fs::read(&path).unwrap();
    let jobs = PreviewJobs::default();
    let first = jobs.begin(new_id()).unwrap();
    let second = jobs.begin(new_id()).unwrap();
    let (a, b) = std::thread::scope(|scope| {
        let left = scope.spawn(|| first.prepare(&path, &dir, false).unwrap());
        let right = second.prepare(&path, &dir, false).unwrap();
        (left.join().unwrap(), right)
    });
    assert_ne!(a.reused, b.reused);
    assert_eq!(a.preview_path, b.preview_path);
    assert_eq!(a.source_path, path);
    assert_ne!(a.preview_path, path);
    let cache = cache_status(&dir).unwrap();
    assert_eq!(cache.files, 1);
    assert_eq!(cache.bytes, a.bytes);
    let info = probe(&a.preview_path);
    let video = &info["streams"][0];
    assert_eq!(video["codec_name"], "h264");
    assert_eq!(video["pix_fmt"], "yuv420p");
    assert_eq!(video["width"], 540);
    assert_eq!(video["height"], 960);
    assert_eq!(video["has_b_frames"], 0);
    assert_eq!(info["streams"][1]["codec_name"], "aac");
    assert_eq!(info["streams"][1]["channels"], 2);
    assert_eq!(decode_luma(&a.preview_path).len(), 14);
    let audio = ffmpeg()
        .arg("-i")
        .arg(&a.preview_path)
        .args(["-vn", "-ar", "8000", "-ac", "1", "-f", "s16le", "-"])
        .output()
        .unwrap();
    assert!(audio.status.success());
    let (samples, _) = audio.stdout.as_chunks::<2>();
    assert!(samples
        .iter()
        .any(|&s| i16::from_le_bytes(s).unsigned_abs() > 1000));
    assert_eq!(fs::read(path).unwrap(), original);
}

#[test]
fn silent_odd_sized_variable_rate_source_keeps_its_presentation_clock() {
    let temp = Temp::new();
    let path = temp.0.join("变帧率.MKV");
    let dir = temp.0.join("cache");
    assert!(ffmpeg()
        .args([
            "-f",
            "lavfi",
            "-i",
            "testsrc=s=641x359:r=25:d=0.6,select='not(eq(n,2)+between(n,6,8))',format=yuv444p",
            "-fps_mode",
            "passthrough",
            "-c:v",
            "ffv1",
            "-threads:v",
            "1",
        ])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let result = PreviewJobs::default()
        .begin(new_id())
        .unwrap()
        .prepare(&path, &dir, false)
        .unwrap();
    let info = probe(&result.preview_path);
    assert_eq!(info["streams"].as_array().unwrap().len(), 1);
    assert_eq!(info["streams"][0]["width"], 640);
    assert_eq!(info["streams"][0]["height"], 358);
    let times = |probe: &serde_json::Value| {
        probe["frames"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| {
                f["best_effort_timestamp_time"]
                    .as_str()
                    .unwrap()
                    .parse::<f64>()
                    .unwrap()
            })
            .collect::<Vec<_>>()
    };
    let expected = times(&probe(&path));
    let actual = times(&info);
    assert_eq!(expected.len(), 11);
    assert_eq!(actual.len(), expected.len());
    for (a, b) in actual.iter().zip(&expected) {
        assert!((a - b).abs() < 0.001, "{actual:?} vs {expected:?}");
    }
}

#[test]
fn corrupt_hits_refresh_and_source_changes_cannot_reuse_stale_movies() {
    let temp = Temp::new();
    let path = temp.0.join("同名源片.mkv");
    ramp(&path, 1);
    let dir = temp.0.join("cache");
    let jobs = PreviewJobs::default();
    let prepare = |refresh| {
        jobs.begin(new_id())
            .unwrap()
            .prepare(&path, &dir, refresh)
            .unwrap()
    };
    let touch = |milliseconds| {
        let modified = SystemTime::UNIX_EPOCH + Duration::from_millis(milliseconds);
        fs::File::open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
    };
    touch(1_700_000_000_100);
    let first = prepare(false);
    fs::write(&first.preview_path, b"truncated").unwrap();
    let replaced = prepare(false);
    assert!(!replaced.reused);
    assert!(!first.preview_path.exists());
    assert!(replaced.preview_path.is_file());
    let refreshed = prepare(true);
    assert!(!refreshed.reused);
    assert_ne!(refreshed.preview_path, replaced.preview_path);
    assert_eq!(cache_status(&dir).unwrap().files, 1);
    // Same location, same size and same second. Modification time alone at
    // second resolution would falsely return the old proxy.
    touch(1_700_000_000_600);
    let changed = prepare(false);
    assert!(!changed.reused);
    assert_ne!(changed.preview_path, refreshed.preview_path);
    assert_eq!(cache_status(&dir).unwrap().files, 2);
    let other = dir.join("请保留.mp4");
    fs::write(&other, b"foreign").unwrap();
    #[cfg(unix)]
    let link = {
        let name = dir.join(format!("vedia-v1-0123456789abcdef-7-{}.mp4", new_id()));
        std::os::unix::fs::symlink(&other, &name).unwrap();
        name
    };
    assert_eq!(jobs.clear(&dir).unwrap().files, 0);
    assert!(!changed.preview_path.exists());
    assert!(path.is_file());
    assert_eq!(fs::read(other).unwrap(), b"foreign");
    #[cfg(unix)]
    assert!(link.is_symlink());
}

#[test]
fn rejecting_non_video_and_playlist_inputs_leaves_no_partial_files() {
    let temp = Temp::new();
    let dir = temp.0.join("cache");
    let jobs = PreviewJobs::default();
    let run = |source: &Path| {
        jobs.begin(new_id())
            .unwrap()
            .prepare(source, &dir, false)
            .unwrap_err()
            .code
    };
    assert_eq!(run(Path::new("relative.mp4")), "preview_unsupported");
    assert_eq!(
        run(Path::new("https://example.invalid/video.mov")),
        "preview_unsupported"
    );
    assert_eq!(run(&temp.0.join("picture.png")), "preview_unsupported");
    assert_eq!(run(&temp.0.join("offline.mov")), "file_not_found");
    assert!(!dir.exists());
    let list = temp.0.join("列表.mp4");
    fs::write(&list, "ffconcat version 1.0\nfile 'unrelated.mov'\n").unwrap();
    assert_eq!(run(&list), "preview_failed");
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
    #[cfg(unix)]
    {
        let alias = temp.0.join("alias");
        std::os::unix::fs::symlink(&dir, &alias).unwrap();
        assert_eq!(jobs.clear(&alias).unwrap_err().code, "preview_cache");
    }
}

#[test]
fn cancellation_and_cache_clear_invalidate_running_and_pending_tasks() {
    let temp = Temp::new();
    let path = temp.0.join("正在生成.mkv");
    let dir = temp.0.join("cache");
    ramp(&path, 2);
    let jobs = PreviewJobs::default();
    let active = jobs.begin("current".into()).unwrap();
    let pending = jobs.begin("following".into()).unwrap();
    assert!(jobs.begin("current".into()).is_err());
    jobs.cancel("current").unwrap();
    assert_eq!(
        active.prepare(&path, &dir, false).unwrap_err().code,
        "cancelled"
    );
    assert!(!dir.exists());
    assert_eq!(jobs.clear(&dir).unwrap().files, 0);
    assert_eq!(
        pending.prepare(&path, &dir, false).unwrap_err().code,
        "cancelled"
    );
    assert!(!dir.exists());
    let task = jobs.begin("current".into()).unwrap();
    std::thread::scope(|scope| {
        let render = scope.spawn(|| task.prepare(&path, &dir, false));
        let started = std::time::Instant::now();
        // Wait for FFmpeg to actually open its staging file, not an assumed
        // encoder startup time. No completed cache entry should be visible.
        while !fs::read_dir(&dir).is_ok_and(|mut entries| entries.next().is_some()) {
            assert!(!render.is_finished() && started.elapsed() < Duration::from_secs(15));
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(cache_status(&dir).unwrap().files, 0);
        jobs.cancel("current").unwrap();
        assert_eq!(render.join().unwrap().unwrap_err().code, "cancelled");
    });
    assert_eq!(fs::read_dir(dir).unwrap().count(), 0);
}

// A dense edit using identical gain in two representations. The short one
// uses the single FFmpeg graph. The other needs multiple picture batches,
// independent voice inputs and two background music passes.
fn dense_edit(dir: &Path) -> (Project, Project) {
    use vedia_lib::model::BgmClip;
    let mut simple = episode(dir);
    let bed = dir.join("配乐.wav");
    assert!(ffmpeg()
        .args(["-f", "lavfi", "-i", "sine=f=880:d=2.75:r=44100"])
        .arg(&bed)
        .status()
        .unwrap()
        .success());
    let audio = probe_asset(&bed, dir).unwrap();
    let ep = &mut simple.episodes[0];
    let shots = &mut ep.scenes[0].shots;
    *shots = (0..12)
        .map(|i| {
            let mut shot = Shot::new(i + 1, format!("短镜 {i}"));
            shot.dialogue_text = shot.title.clone();
            let mut take = shots[(i % 2) as usize].picture_takes[0].clone();
            take.id = new_id();
            take.trim_out_us = take.trim_in_us + 202_377;
            shot.active_picture_id = Some(take.id.clone());
            shot.picture_takes.push(take);
            shot
        })
        .collect();
    ep.bgm_clips.push(BgmClip {
        id: new_id(),
        asset_id: audio.id.clone(),
        label: "底乐".into(),
        timeline_start_us: 75_031,
        trim_in_us: 25_123,
        trim_out_us: 2_725_000,
        volume: 0.5,
        muted: false,
        fade_in_us: 730_761,
        fade_out_us: 570_432,
    });
    simple.assets.push(audio);
    let mut layered = simple.clone();
    let ep = &mut layered.episodes[0];
    for shot in &mut ep.scenes[0].shots {
        let picture = &mut shot.picture_takes[0];
        picture.volume = 0.5;
        let mut voice = picture.clone();
        voice.id = new_id();
        shot.active_voice_id = Some(voice.id.clone());
        shot.voice_takes.push(voice);
    }
    ep.bgm_clips = (0..16)
        .map(|_| {
            let mut bed = ep.bgm_clips[0].clone();
            bed.id = new_id();
            bed.volume /= 16.0;
            bed
        })
        .collect();
    (simple, layered)
}

fn samples(path: &Path) -> Vec<f32> {
    let decoded = ffmpeg()
        .arg("-i")
        .arg(path)
        .args(["-map", "0:a:0", "-f", "f32le", "-"])
        .output()
        .unwrap();
    assert!(
        decoded.status.success(),
        "{}",
        String::from_utf8_lossy(&decoded.stderr)
    );
    decoded
        .stdout
        .as_chunks::<4>()
        .0
        .iter()
        .map(|chunk| f32::from_le_bytes(*chunk))
        .collect()
}

#[test]
fn many_inputs_match_one_graph_through_a_fractional_range_and_music_fades() {
    use std::sync::Mutex;
    let temp = Temp::new();
    let (simple, layered) = dense_edit(&temp.0);
    let render = |project, name| {
        let out = temp.0.join(name);
        let seen = Mutex::new(Vec::new());
        let result = render_mp4_range(
            project,
            &out,
            Some(RenderRange {
                start_us: 146_495,
                end_us: 2_232_323,
            }),
            &AtomicBool::new(false),
            |pct| seen.lock().unwrap().push(pct),
        )
        .unwrap();
        let progress = seen.into_inner().unwrap();
        assert_eq!(progress.last(), Some(&100));
        assert!(progress.windows(2).all(|p| p[0] < p[1]), "{progress:?}");
        let srt = fs::read_to_string(result.srt_path.unwrap()).unwrap();
        assert!(srt.contains("00:00:00,000 --> 00:00:00,055\n短镜 0"));
        assert!(srt.contains("00:00:02,079\n短镜 10"));
        // The six-millisecond tail carries audio but no picture or cue.
        assert!(!srt.contains("短镜 11"));
        (decode_luma(&out), samples(&out), srt)
    };
    let (expected_frames, expected_audio, expected_text) = render(&simple, "基准.mp4");
    let (frames, audio, text) = render(&layered, "多轨.mp4");
    assert_eq!(frames.len(), 63);
    assert_eq!(frames.len(), expected_frames.len());
    for (a, b) in frames.iter().zip(expected_frames) {
        assert!(a.abs_diff(b) <= 5, "{a} vs {b}");
    }
    assert_eq!(text, expected_text);
    assert_eq!(audio.len(), expected_audio.len());
    // Check the waveform on both stereo channels, including across each cut.
    // Allow minor AAC quantisation differences when summing many float inputs.
    let power = expected_audio
        .iter()
        .map(|x| f64::from(*x).powi(2))
        .sum::<f64>();
    let error = audio
        .iter()
        .zip(expected_audio)
        .map(|(a, b)| f64::from(a - b).powi(2))
        .sum::<f64>();
    assert!(
        power > 100.0 && error < power * 0.001,
        "error {error} / {power}"
    );
    // A marked export must line up with the same samples in the full
    // episode. Compare both neighbours to distinguish a one-sample shift
    // from normal AAC differences at new packet boundaries.
    let whole = temp.0.join("整集多轨.mp4");
    export_mp4(&layered, &whole).unwrap();
    let original = samples(&whole);
    let offset = (146_495_u64 * 48_000 + 500_000) / 1_000_000;
    for start in (4096..92_000).step_by(8192) {
        let distance = |index: usize| {
            let reference = &original[2 * (index + start)..][..8192];
            let cut = &audio[2 * start..][..8192];
            reference
                .iter()
                .zip(cut)
                .map(|(a, b)| f64::from(a - b).powi(2))
                .sum::<f64>()
        };
        let offset = offset as usize;
        let aligned = distance(offset);
        let neighbour = distance(offset - 1).min(distance(offset + 1));
        assert!(
            aligned * 2.0 < neighbour,
            "sample {start}: {aligned} vs {neighbour}"
        );
    }
    assert!(!fs::read_dir(&temp.0).unwrap().any(|d| d
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".vedia-")));
}

#[test]
fn cancelling_both_picture_and_music_passes_keeps_delivery_and_cleans_scratch() {
    use std::sync::atomic::Ordering;
    let temp = Temp::new();
    let (_, project) = dense_edit(&temp.0);
    let output = temp.0.join("成片.mp4");
    let subtitle = output.with_extension("srt");
    fs::write(&output, b"approved video").unwrap();
    fs::write(&subtitle, b"edited captions").unwrap();
    let before = fs::read_dir(&temp.0).unwrap().count();
    for at in [1, 76] {
        let cancelled = AtomicBool::new(false);
        let result = render_mp4_range(&project, &output, None, &cancelled, |pct| {
            if pct >= at && pct < 100 {
                cancelled.store(true, Ordering::Release);
            }
        });
        assert_eq!(result.unwrap_err().code, "cancelled");
        assert_eq!(fs::read(&output).unwrap(), b"approved video");
        assert_eq!(fs::read(&subtitle).unwrap(), b"edited captions");
        assert_eq!(fs::read_dir(&temp.0).unwrap().count(), before);
    }
}

#[test]
fn replacing_a_source_during_export_never_publishes_a_mixed_revision() {
    use std::sync::atomic::Ordering;
    let temp = Temp::new();
    let (_, project) = dense_edit(&temp.0);
    let source = Path::new(&project.assets[0].source_path);
    let replacement = temp.0.join("新原片.mkv");
    fs::copy(source, &replacement).unwrap();
    // On macOS the identity check also covers replacements that preserve
    // both the original file length and its modification time.
    #[cfg(unix)]
    let modified = source.metadata().unwrap().modified().unwrap();
    #[cfg(not(unix))]
    let modified = SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000);
    fs::File::options()
        .write(true)
        .open(&replacement)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    let output = temp.0.join("定稿.mp4");
    fs::write(&output, b"approved").unwrap();
    let replaced = AtomicBool::new(false);
    let result = render_mp4_range(&project, &output, None, &AtomicBool::new(false), |pct| {
        if pct >= 75 && !replaced.swap(true, Ordering::Relaxed) {
            fs::rename(&replacement, source).unwrap();
        }
    });
    assert!(replaced.load(Ordering::Relaxed));
    let error = result.unwrap_err();
    assert_eq!(error.code, "source_changed");
    assert!(error.message.contains("灰阶 测试.mkv"));
    assert_eq!(fs::read(&output).unwrap(), b"approved");
    assert!(!output.with_extension("srt").exists());
    assert!(!fs::read_dir(&temp.0).unwrap().any(|d| d
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".vedia-")));
}

#[test]
fn a_held_vfr_frame_survives_a_cut_with_no_new_source_packets() {
    let temp = Temp::new();
    let mut project = episode(&temp.0);
    let source = Path::new(&project.assets[0].source_path);
    // Only two video packets at 0 and 1 second. Both 100 ms cuts begin
    // inside a held frame and end before any new picture arrives.
    assert!(ffmpeg()
        .args([
            "-f",
            "lavfi",
            "-i",
            "nullsrc=s=320x180:r=24:d=2,geq=lum=16+8*N:cb=128:cr=128",
            "-f",
            "lavfi",
            "-i",
            "sine=f=440:r=48000:d=2",
            "-vf",
            "select='not(mod(n,24))'",
            "-fps_mode:v",
            "vfr",
            "-c:v",
            "mpeg4",
            "-q:v",
            "1",
            "-c:a",
            "pcm_s16le"
        ])
        .arg(source)
        .status()
        .unwrap()
        .success());
    project.settings.fps = "10/1".into();
    for shot in &mut project.episodes[0].scenes[0].shots {
        let take = &mut shot.picture_takes[0];
        take.trim_out_us = take.trim_in_us + 100_000;
    }
    let output = temp.0.join("静止段.mp4");
    export_mp4(&project, &output).unwrap();
    let luma = decode_luma(&output);
    assert_eq!(luma.len(), 2);
    assert!(luma[0] < 25 && luma[1] > 190, "{luma:?}");
}

#[test]
fn a_shortened_tail_cannot_be_hidden_by_repeating_the_last_good_frame() {
    let temp = Temp::new();
    let mut project = episode(&temp.0);
    let second = &mut project.episodes[0].scenes[0].shots[1].picture_takes[0];
    second.trim_in_us = 750_000;
    second.trim_out_us = 1_400_000;
    ramp(Path::new(&project.assets[0].source_path), 1);
    // The marked area remains usable. The full second shot now lacks
    // its final 400 ms even though it can still decode its first frame.
    let output = temp.0.join("旧成片.mp4");
    render_mp4_range(
        &project,
        &output,
        Some(RenderRange {
            start_us: 0,
            end_us: 800_000,
        }),
        &AtomicBool::new(false),
        |_| {},
    )
    .unwrap();
    assert_eq!(decode_luma(&output).len(), 24);
    let previous = fs::read(&output).unwrap();
    let error = export_mp4(&project, &output).unwrap_err();
    assert_eq!(error.code, "incomplete_video");
    assert_eq!(fs::read(&output).unwrap(), previous);
}

#[test]
fn cancelling_a_cold_preflight_does_not_start_a_render() {
    use std::sync::atomic::Ordering;
    let temp = Temp::new();
    let mut project = episode(&temp.0);
    let source = project.assets[0].clone();
    let first = project.episodes[0].scenes[0].shots[0].clone();
    let mut shots = Vec::new();
    for i in 0..12 {
        let path = temp.0.join(format!("未探测 {i}.mkv"));
        fs::copy(&source.source_path, &path).unwrap();
        let mut asset = source.clone();
        asset.id = new_id();
        asset.source_path = path.to_string_lossy().into_owned();
        let mut shot = first.clone();
        shot.id = new_id();
        shot.picture_takes[0].asset_id = asset.id.clone();
        project.assets.push(asset);
        shots.push(shot);
    }
    project.episodes[0].scenes[0].shots = shots;
    let output = temp.0.join("原成片.mp4");
    fs::write(&output, b"approved").unwrap();
    let flag = AtomicBool::new(false);
    let before = fs::read_dir(&temp.0).unwrap().count();
    let result = render_mp4_range(&project, &output, None, &flag, |pct| {
        assert!((1..=10).contains(&pct));
        flag.store(true, Ordering::Release);
    });
    assert_eq!(result.unwrap_err().code, "cancelled");
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), before);
    assert_eq!(fs::read(&output).unwrap(), b"approved");
}

#[test]
fn a_color_matrix_change_at_a_batch_boundary_matches_a_two_shot_edit() {
    let temp = Temp::new();
    let mut project = Project::new("色彩矩阵", "16:9", "10/1");
    project.settings.width = 320;
    project.settings.height = 180;
    // Identical YUV codes with different input matrices must be interpreted
    // consistently even if the second source starts a separate FFmpeg job.
    for matrix in ["bt709", "smpte170m"] {
        let path = temp.0.join(format!("{matrix}.mkv"));
        assert!(ffmpeg().args([
            "-f", "lavfi", "-i",
            &format!("color=c=red:s=320x180:r=24:d=2,setparams=colorspace={matrix}:range=tv:color_primaries={matrix}:color_trc={matrix}"),
            "-c:v", "ffv1", "-threads:v", "1"
        ]).arg(&path).status().unwrap().success());
        project.assets.push(probe_asset(&path, &temp.0).unwrap());
    }
    let mut render = |dense| {
        let spans = if dense {
            vec![100_000; 20]
        } else {
            vec![1_600_000, 400_000]
        };
        project.episodes[0].scenes[0].shots = spans
            .into_iter()
            .enumerate()
            .map(|(i, span)| {
                let index = usize::from(i >= if dense { 16 } else { 1 });
                let mut shot = Shot::new(i as u32 + 1, "红色");
                let take = Take {
                    id: new_id(),
                    asset_id: project.assets[index].id.clone(),
                    label: "原片".into(),
                    trim_in_us: 0,
                    trim_out_us: span,
                    volume: 1.0,
                    muted: false,
                    rating: TakeRating::Normal,
                    note: String::new(),
                    created_at: String::new(),
                    origin: None,
                };
                shot.active_picture_id = Some(take.id.clone());
                shot.picture_takes.push(take);
                shot
            })
            .collect();
        let out = temp.0.join(if dense { "分批.mp4" } else { "两镜.mp4" });
        export_mp4(&project, &out).unwrap();
        let info = probe(&out);
        (decode_luma(&out), info["streams"][0].clone())
    };
    let (reference, expected) = render(false);
    let (actual, stream) = render(true);
    assert_eq!(reference.len(), 20);
    assert_eq!(actual.len(), 20);
    assert!(reference[0].abs_diff(reference[16]) > 8, "{reference:?}");
    for (x, y) in reference.iter().zip(&actual) {
        assert!(x.abs_diff(*y) <= 5, "{reference:?} vs {actual:?}");
    }
    for tag in [
        "color_space",
        "color_range",
        "color_transfer",
        "color_primaries",
    ] {
        assert_eq!(expected[tag], stream[tag], "{tag}: {expected} vs {stream}");
    }
}

fn grayscale(path: &Path) -> Vec<u8> {
    let output = ffmpeg()
        .arg("-i")
        .arg(path)
        .args(["-an", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

#[test]
fn poster_uses_picture_duration_then_falls_back_to_the_first_frame() {
    let temp = Temp::new();
    for (name, video, white) in [
        // Position one fifth into the picture, beyond the two black frames.
        (
            "声音更长.mov",
            "color=white:s=160x90:r=25:d=0.52,drawbox=w=iw:h=ih:color=black:t=fill:enable='lt(n,2)'",
            true,
        ),
        // Matroska can omit the video duration. Seeking into the sound
        // tail produces no frame at all. A valid black first frame counts.
        ("黑场.mkv", "color=black:s=160x90:r=25:d=0.04", false),
    ] {
        let path = temp.0.join(name);
        assert!(ffmpeg()
            .args([
                "-f", "lavfi", "-i", video,
                "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=9",
                "-c:v", "mpeg4", "-threads:v", "1", "-c:a", "pcm_s16le",
            ])
            .arg(&path)
            .status()
            .unwrap()
            .success());
        let asset = probe_asset(&path, &temp.0).unwrap();
        assert!(asset.has_audio);
        assert_eq!(asset.duration_us, 9_000_000, "{name}");
        let poster = asset.thumbnail_path.expect(name);
        let pixels = grayscale(Path::new(&poster));
        assert_eq!(pixels.len(), 160 * 90, "{name}");
        assert!(pixels.iter().all(|&p| if white { p > 220 } else { p < 28 }), "{name}");
    }
}

#[test]
fn portrait_matrix_anamorphic_movie_and_exif_photo_keep_their_display_shape() {
    let temp = Temp::new();
    let dir = &temp.0;
    let wide = dir.join("宽银幕.mov");
    let rotated = dir.join("竖拍.mov");
    let photo = dir.join("相机照片.jpg");
    // A 240x180 raster shown as 16:9. The bright half is on the left
    // before rotation and at the top after a quarter-turn clockwise.
    assert!(ffmpeg()
        .args([
            "-f","lavfi","-i",
            "color=c=white:s=240x180:r=25:d=0.4,drawbox=x=iw/2:w=iw/2:h=ih:t=fill:color=gray,setsar=4/3",
            "-c:v","mpeg4","-threads:v","1",
        ])
        .arg(&wide).status().unwrap().success());
    assert!(ffmpeg()
        .args(["-display_rotation", "-90", "-i"])
        .arg(&wide)
        .args(["-c", "copy"])
        .arg(&rotated)
        .status()
        .unwrap()
        .success());

    // Same coded image, but JFIF density is a printing hint. EXIF 6 is a
    // clockwise turn; the photo should be 3:4, unlike the 9:16 movie.
    assert!(ffmpeg()
        .arg("-i")
        .arg(&wide)
        .args(["-frames:v", "1", "-update", "1"])
        .arg(&photo)
        .status()
        .unwrap()
        .success());
    let original = fs::read(&photo).unwrap();
    let exif = b"\xff\xe1\x00\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    fs::write(&photo, [&original[..2], exif, &original[2..]].concat()).unwrap();

    let mut project = Project::new("横竖混剪", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    let shots = &mut project.episodes[0].scenes[0].shots;
    shots.clear();
    for (path, width, height) in [(&wide, 320, 180), (&rotated, 180, 320), (&photo, 180, 240)] {
        let asset = probe_asset(path, dir).unwrap();
        assert_eq!((asset.width, asset.height), (Some(width), Some(height)));
        if path != &photo {
            let poster = Path::new(asset.thumbnail_path.as_ref().unwrap());
            let info = probe(poster);
            assert_eq!(info["streams"][0]["width"], width);
            assert_eq!(info["streams"][0]["height"], height);
            let pixels = grayscale(poster);
            let (bright, gray) = if path == &wide {
                (90 * 320 + 60, 90 * 320 + 260)
            } else {
                (60 * 180 + 90, 260 * 180 + 90)
            };
            assert!(pixels[bright] > 220 && (95..=160).contains(&pixels[gray]));
        }
        let mut shot = Shot::new(shots.len() as u32 + 1, "镜头");
        let take = Take {
            id: new_id(),
            asset_id: asset.id.clone(),
            label: "原片".into(),
            trim_in_us: 0,
            trim_out_us: 200_000,
            volume: 1.0,
            muted: false,
            rating: TakeRating::Normal,
            note: String::new(),
            created_at: String::new(),
            origin: None,
        };
        shot.active_picture_id = Some(take.id.clone());
        shot.picture_takes.push(take);
        shots.push(shot);
        project.assets.push(asset);
    }

    let proxy = PreviewJobs::default()
        .begin(new_id())
        .unwrap()
        .prepare(&rotated, &dir.join("cache"), false)
        .unwrap();
    let info = probe(&proxy.preview_path);
    let video = &info["streams"][0];
    assert_eq!(video["width"], 180);
    assert_eq!(video["height"], 320);
    assert_eq!(video["sample_aspect_ratio"], "1:1");
    let pixels = grayscale(&proxy.preview_path);
    assert!(pixels[60 * 180 + 90] > 220 && (95..=160).contains(&pixels[260 * 180 + 90]));

    let strip = dir.join("胶片.jpg");
    fs::write(
        &strip,
        vedia_lib::filmstrip::sheet(&wide, 0, 400_000).unwrap(),
    )
    .unwrap();
    let pixels = grayscale(&strip);
    assert_eq!(pixels.len(), 1024 * 72);
    assert!(pixels[36 * 1024 + 5] > 220 && (95..=160).contains(&pixels[36 * 1024 + 122]));

    // Check content bounds as well as the container dimensions. Metadata
    // alone can't distinguish a stretched image from a letterboxed one.
    for (width, height) in [(320, 180), (180, 320)] {
        project.settings.width = width;
        project.settings.height = height;
        let output = dir.join(format!("{width}x{height}.mp4"));
        export_mp4(&project, &output).unwrap();
        let pixels = grayscale(&output);
        let (w, h) = (width as usize, height as usize);
        assert_eq!(pixels.len(), w * h * 15);
        let at = |shot: usize, x: usize, y: usize| pixels[(shot * 5 + 2) * w * h + y * w + x];
        assert!(at(0, 8, h / 2) > 220 && (95..=160).contains(&at(0, w - 8, h / 2)));
        assert!(at(1, w / 2, 12) > 220 && (95..=160).contains(&at(1, w / 2, h - 12)));
        if width == 320 {
            assert!(at(1, 100, 20) < 25 && at(1, 117, 20) > 220);
            assert!(at(2, 84, 20) < 25 && at(2, 100, 20) > 220);
        } else {
            assert!(at(0, 10, 100) < 25 && at(0, 10, 120) > 220);
            assert!(at(2, 10, 30) < 25 && at(2, 10, 50) > 220);
        }
    }
}

fn truncate_before_packet(path: &Path, track: &str, seconds: f64) -> u64 {
    let output = Command::new(resolve_binary("ffprobe").unwrap())
        .args([
            "-v",
            "error",
            "-select_streams",
            track,
            "-show_entries",
            "packet=pos,pts_time",
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .unwrap();
    assert!(output.status.success());
    let positions: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let packet = positions["packets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["pts_time"].as_str().unwrap().parse::<f64>().unwrap() >= seconds)
        .unwrap();
    let cutoff = packet["pos"].as_str().unwrap().parse::<u64>().unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_len(cutoff)
        .unwrap();
    cutoff
}

#[test]
fn an_interrupted_copy_with_its_full_index_keeps_only_the_valid_head_usable() {
    let cancel = AtomicBool::new(false);
    let head = Some(RenderRange {
        start_us: 0,
        end_us: 500_000,
    });
    for name in ["未拷完.mov", "未拷完.mkv"] {
        let temp = Temp::new();
        let mut project = episode(&temp.0);
        let path = temp.0.join(name);
        let mut remux = ffmpeg();
        remux
            .arg("-i")
            .arg(&project.assets[0].source_path)
            .args(["-c", "copy"]);
        if name.ends_with(".mov") {
            remux.args(["-movflags", "+faststart"]);
        }
        assert!(remux.arg(&path).status().unwrap().success());
        let mut asset = probe_asset(&path, &temp.0).unwrap();
        asset.id.clone_from(&project.assets[0].id);
        project.assets[0] = asset;

        // Keep the original duration and sample table. Cutting exactly at a
        // packet boundary can produce a successful EOF even with -xerror.
        let cutoff = truncate_before_packet(&path, "V:0", 1.4);
        let old = temp.0.join("审片.mp4");
        let srt = old.with_extension("srt");
        fs::write(&old, b"approved").unwrap();
        fs::write(&srt, b"original").unwrap();
        let before = fs::read_dir(&temp.0).unwrap().count();
        let err = export_mp4(&project, &old).unwrap_err();
        assert_eq!(err.code, "incomplete_video", "{name}: {err}");
        assert_eq!(fs::read(&old).unwrap(), b"approved");
        assert_eq!(fs::read(&srt).unwrap(), b"original");
        assert_eq!(fs::read_dir(&temp.0).unwrap().count(), before);
        let selected = temp.0.join("可用部分.mp4");
        render_mp4_range(&project, &selected, head, &cancel, |_| {}).unwrap();
        assert_eq!(decode_luma(&selected).len(), 15);
        assert!(analyze_mix(&project, head, &cancel).unwrap().left > 0.05);
        assert!(analyze_mix(&project, None, &cancel).is_err(), "{name}");
        let cache = temp.0.join("代理");
        assert!(PreviewJobs::default()
            .begin(new_id())
            .unwrap()
            .prepare(&path, &cache, false)
            .is_err());
        assert_eq!(fs::read_dir(cache).unwrap().count(), 0);
        assert_eq!(fs::metadata(&path).unwrap().len(), cutoff);
    }
}

#[test]
fn a_complete_sparse_video_track_survives_a_partially_copied_microphone() {
    let temp = Temp::new();
    let mut project = episode(&temp.0);
    let path = temp.0.join("间隔画面.mkv");
    // Frames at 0 and 1.5 seconds, then a legitimate hold over the
    // remaining microphone track. The file stops at an audio packet.
    assert!(ffmpeg()
        .arg("-i")
        .arg(&project.assets[0].source_path)
        .args([
            "-vf",
            "select='not(mod(n,36))'",
            "-fps_mode:v",
            "vfr",
            "-c:v",
            "mpeg4",
            "-q:v",
            "1",
            "-c:a",
            "copy"
        ])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    project.assets[0].source_path = path.to_string_lossy().into_owned();
    truncate_before_packet(&path, "a:0", 1.8);
    let select = |project: &mut Project, end, muted| {
        let shots = &mut project.episodes[0].scenes[0].shots;
        shots[0].picture_takes[0].trim_out_us = 225_000;
        let second = &mut shots[1].picture_takes[0];
        second.trim_in_us = 1_625_000;
        second.trim_out_us = end;
        second.muted = muted;
    };
    let output = temp.0.join("静止镜头.mp4");
    select(&mut project, 1_725_000, false);
    export_mp4(&project, &output).unwrap();
    let luma = decode_luma(&output);
    assert!(luma[0] < 25 && *luma.last().unwrap() > 130, "{luma:?}");
    select(&mut project, 1_950_000, false);
    assert_eq!(
        export_mp4(&project, &output).unwrap_err().code,
        "incomplete_video"
    );
    select(&mut project, 1_950_000, true);
    export_mp4(&project, &output).unwrap();
    assert!(*decode_luma(&output).last().unwrap() > 130);
}
