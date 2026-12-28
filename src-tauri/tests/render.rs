use std::{fs, path::PathBuf, process::Command};
use vedia_lib::{
    media::{export_mp4, probe_asset, resolve_binary},
    model::{BgmClip, Project, Shot, Take, TakeRating},
    project_io::{load_project_file, save_project_file},
    timeutil::new_id,
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn render_preserves_late_audio_and_cuts_voice_at_picture_boundary() {
    let tmp = Temp(std::env::temp_dir().join(format!("Vedia 导出 {}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let ffmpeg = resolve_binary("ffmpeg").expect("requires FFmpeg on PATH");
    let video = tmp.0.join("镜头 A.mp4");
    let tone = tmp.0.join("配音.wav");
    let still = tmp.0.join("竖屏图.png");
    for (src, path) in [
        ("testsrc2=s=320x180:d=2:r=25", &video),
        ("sine=f=500:d=2:r=48000", &tone),
        ("color=c=gold:s=180x320:d=1", &still),
    ] {
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(["-v", "error", "-f", "lavfi", "-i", src]);
        if path == &video {
            cmd.args(["-c:v", "mpeg4"]);
        } else if path == &still {
            cmd.args(["-frames:v", "1", "-update", "1"]);
        }
        assert!(cmd.arg(path).status().unwrap().success());
    }
    let picture = probe_asset(&video, &tmp.0).unwrap();
    let image = probe_asset(&still, &tmp.0).unwrap();
    let audio = probe_asset(&tone, &tmp.0).unwrap();
    assert!(picture.thumbnail_path.is_some());
    assert!(audio.thumbnail_path.is_some());
    let invalid = tmp.0.join("bad.mov");
    fs::write(&invalid, "not media").unwrap();
    assert!(probe_asset(&invalid, &tmp.0).is_err());

    let mut project = Project::new("测试", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    let take = |id: &str, end| Take {
        id: new_id(),
        asset_id: id.into(),
        label: "v1".into(),
        trim_in_us: 0,
        trim_out_us: end,
        volume: 1.0,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
    };
    let ep = &mut project.episodes[0];
    let shots = &mut ep.scenes[0].shots;
    shots.push(Shot::new(2, "第二镜"));
    for shot in shots.iter_mut() {
        let pic = take(&picture.id, 1_000_000);
        shot.active_picture_id = Some(pic.id.clone());
        shot.picture_takes.push(pic);
        shot.dialogue_text = shot.title.clone();
    }
    shots[1].picture_takes[0].asset_id = image.id.clone();
    let voice = take(&audio.id, 2_000_000);
    shots[0].active_voice_id = Some(voice.id.clone());
    shots[0].voice_takes.push(voice);
    ep.bgm_clips.push(BgmClip {
        id: new_id(),
        asset_id: audio.id.clone(),
        label: "尾声".into(),
        timeline_start_us: 1_500_000,
        trim_in_us: 0,
        trim_out_us: 2_000_000,
        volume: 0.5,
        muted: false,
    });
    project.assets = vec![picture, audio, image];
    let path = tmp.0.join("工程.json");
    save_project_file(&path, &mut project).unwrap();
    let project = load_project_file(&path).unwrap();
    let out = tmp.0.join("成片.mp4");
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, 2_000_000);
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(probe.status.success());
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    let streams = info["streams"].as_array().unwrap();
    assert_eq!(streams[0]["codec_name"], "h264");
    assert_eq!(streams[0]["width"], 320);
    assert_eq!(streams[0]["height"], 180);
    assert_eq!(streams[0]["nb_frames"], "50");
    assert_eq!(streams[1]["codec_name"], "aac");
    let srt = fs::read_to_string(result.srt_path.unwrap()).unwrap();
    assert!(srt.contains("00:00:01,000 --> 00:00:02,000\n第二镜"));
    let decoded = Command::new(&ffmpeg)
        .arg("-v")
        .arg("error")
        .arg("-i")
        .arg(&out)
        .args(["-map", "0:a", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"])
        .output()
        .unwrap();
    assert!(decoded.status.success());
    let samples: Vec<_> = decoded
        .stdout
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs())
        .collect();
    assert!(
        (15900..=16500).contains(&samples.len()),
        "{}",
        samples.len()
    );
    assert!(samples[2000..6000].iter().any(|s| *s > 1000));
    assert!(samples[9000..11000].iter().all(|s| *s < 50));
    assert!(samples[13000..15000].iter().any(|s| *s > 500));
    assert_eq!(
        export_mp4(&project, &video).unwrap_err().code,
        "source_conflict"
    );
    fs::remove_file(tone).unwrap();
    assert_eq!(
        export_mp4(&project, &out).unwrap_err().code,
        "missing_audio"
    );
}

#[test]
fn cancel_after_progress_keeps_destination_and_removes_partial_file() {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    };
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-cancel-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let out = tmp.0.join("已有成片.mp4");
    fs::write(&out, b"original").unwrap();
    let mut project = Project::new("取消测试", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    project.episodes[0].scenes[0].shots[0].fallback_duration_us = 6_000_000;
    let flag = AtomicBool::new(false);
    let progress = Mutex::new(vec![]);
    let result = vedia_lib::media::render_mp4(&project, &out, &flag, |value| {
        progress.lock().unwrap().push(value);
        flag.store(true, Ordering::Release);
    });
    assert_eq!(result.unwrap_err().code, "cancelled");
    assert!(!progress.lock().unwrap().is_empty());
    assert_eq!(fs::read(&out).unwrap(), b"original");
    assert_eq!(fs::read_dir(&tmp.0).unwrap().count(), 1);
}

// Repeated cuts off the frame grid must not accumulate a full frame per shot.
#[test]
fn fractional_cuts_do_not_drift() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-cuts-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let out = tmp.0.join("节奏测试.mp4");
    let mut project = Project::new("节奏", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    project.episodes[0].scenes[0].shots = (1..=20)
        .map(|i| {
            let mut s = Shot::new(i, format!("镜头 {i}"));
            s.fallback_duration_us = 650_000;
            s.dialogue_text = s.title.clone();
            s.subtitle_enabled = true;
            s
        })
        .collect();
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, 13_000_000);
    let srt = fs::read_to_string(result.srt_path.unwrap()).unwrap();
    assert!(srt.contains("00:00:12,350 --> 00:00:13,000\n镜头 20"));
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(probe.status.success());
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    assert_eq!(info["streams"][0]["nb_frames"], "325");
    for stream in info["streams"].as_array().unwrap() {
        let duration = stream["duration"].as_str().unwrap().parse::<f64>().unwrap();
        assert!((duration - 13.0).abs() < 0.025, "{stream}");
    }
}

// Inspect every cut, not just the final length. White frames are a looped
// still, black frames come from a trimmed 24 fps source.
#[test]
fn mixed_sources_follow_absolute_cut_positions() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-mixed-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let ffmpeg = resolve_binary("ffmpeg").unwrap();
    let mut project = Project::new("对齐", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    for (file, color) in [("white.png", "white"), ("black.mp4", "black")] {
        let path = tmp.0.join(file);
        let mut cmd = Command::new(&ffmpeg);
        cmd.args([
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            &format!("color=c={color}:s=320x180:d=1:r=24"),
        ]);
        if color == "white" {
            cmd.args(["-frames:v", "1", "-update", "1"]);
        } else {
            cmd.args(["-c:v", "mpeg4"]);
        }
        assert!(cmd.arg(&path).status().unwrap().success());
        project.assets.push(probe_asset(&path, &tmp.0).unwrap());
    }
    project.episodes[0].scenes[0].shots = (0..8)
        .map(|i| {
            let mut shot = Shot::new(i + 1, format!("镜头 {i}"));
            let take = Take {
                id: new_id(),
                asset_id: project.assets[(i % 2) as usize].id.clone(),
                label: "v1".into(),
                trim_in_us: 100_000,
                trim_out_us: 750_000,
                volume: 1.0,
                rating: TakeRating::Normal,
                note: String::new(),
                created_at: String::new(),
            };
            shot.active_picture_id = Some(take.id.clone());
            shot.picture_takes.push(take);
            shot
        })
        .collect();
    for (rate, fps) in [("25/1", 25.0_f64), ("30000/1001", 30000.0 / 1001.0)] {
        project.settings.fps = rate.into();
        let out = tmp.0.join("混剪.mp4");
        export_mp4(&project, &out).unwrap();
        let raw = Command::new(&ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(&out)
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
            raw.status.success(),
            "{}",
            String::from_utf8_lossy(&raw.stderr)
        );
        let expected = (8.0 * 0.65 * fps).round() as usize;
        if raw.stdout.len() != expected {
            let probe = Command::new(resolve_binary("ffprobe").unwrap())
                .args(["-v","error","-select_streams","v:0","-count_frames","-show_entries",
                    "stream=duration,nb_frames,nb_read_frames,has_b_frames,r_frame_rate,avg_frame_rate,start_time",
                    "-of","compact"])
                .arg(&out).output().unwrap();
            panic!(
                "{rate}: expected {expected} frames, decoded {}. {}",
                raw.stdout.len(),
                String::from_utf8_lossy(&probe.stdout)
            );
        }
        let mut offset = 0;
        for i in 1..=8 {
            let end = (i as f64 * 0.65 * fps).round() as usize;
            assert!(
                raw.stdout[offset..end]
                    .iter()
                    .all(|&pixel| (pixel > 127) == (i % 2 == 1)),
                "{rate} shot {i}: {offset}..{end}"
            );
            offset = end;
        }
        assert_eq!(raw.stdout.len(), offset, "{rate}");
    }
}

#[test]
fn speed_export_aligns_silent_and_mixed_audio_shots() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-speed-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();
    let ffmpeg = resolve_binary("ffmpeg").expect("requires FFmpeg on PATH");
    let voiced = tmp.0.join("有声.mp4");
    let silent = tmp.0.join("无声.mp4");
    for (src, path, audio) in [
        ("testsrc2=s=320x180:d=2:r=25", &voiced, true),
        ("testsrc2=s=320x180:d=2:r=25", &silent, false),
    ] {
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(["-v", "error", "-f", "lavfi", "-i", src]);
        if audio {
            cmd.args(["-f", "lavfi", "-i", "sine=f=440:d=2:r=48000", "-shortest"]);
        }
        cmd.args(["-c:v", "mpeg4"]);
        if audio {
            cmd.args(["-c:a", "aac"]);
        }
        assert!(cmd.arg(path).status().unwrap().success());
    }
    let voiced_asset = probe_asset(&voiced, &tmp.0).unwrap();
    let silent_asset = probe_asset(&silent, &tmp.0).unwrap();
    assert!(voiced_asset.has_audio);
    assert!(!silent_asset.has_audio);

    let mut project = Project::new("变速", "16:9", "25/1");
    project.settings.width = 320;
    project.settings.height = 180;
    let make_take = |asset_id: &str| Take {
        id: new_id(),
        asset_id: asset_id.into(),
        label: "v1".into(),
        trim_in_us: 0,
        trim_out_us: 2_000_000,
        volume: 1.0,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
    };
    {
        let shots = &mut project.episodes[0].scenes[0].shots;
        let first = make_take(&voiced_asset.id);
        shots[0].active_picture_id = Some(first.id.clone());
        shots[0].picture_takes.push(first);
        shots[0].speed = 2.0;
        shots[0].dialogue_text = "快镜".into();
        shots.push(Shot::new(2, "慢镜"));
        let second = make_take(&silent_asset.id);
        shots[1].active_picture_id = Some(second.id.clone());
        shots[1].picture_takes.push(second);
        shots[1].speed = 0.5;
        shots[1].dialogue_text = "慢镜".into();
    }
    project.assets = vec![voiced_asset, silent_asset];
    let assembled = project.assemble_active_episode();
    assert_eq!(assembled[0].duration_us, 1_000_000);
    assert_eq!(assembled[1].duration_us, 4_000_000);
    let out = tmp.0.join("变速成片.mp4");
    let result = export_mp4(&project, &out).unwrap();
    assert_eq!(result.duration_us, 5_000_000);
    let probe = Command::new(resolve_binary("ffprobe").unwrap())
        .args(["-v", "error", "-show_streams", "-of", "json"])
        .arg(&out)
        .output()
        .unwrap();
    assert!(probe.status.success());
    let info: serde_json::Value = serde_json::from_slice(&probe.stdout).unwrap();
    let streams = info["streams"].as_array().unwrap();
    assert_eq!(streams[0]["codec_name"], "h264");
    assert_eq!(streams[0]["nb_frames"], "125");
    assert_eq!(streams[1]["codec_name"], "aac");
    for stream in streams {
        let duration = stream["duration"].as_str().unwrap().parse::<f64>().unwrap();
        assert!((duration - 5.0).abs() < 0.08, "{stream}");
    }
    let srt = fs::read_to_string(result.srt_path.unwrap()).unwrap();
    assert!(srt.contains("00:00:00,000 --> 00:00:01,000\n快镜"));
    assert!(srt.contains("00:00:01,000 --> 00:00:05,000\n慢镜"));
}
