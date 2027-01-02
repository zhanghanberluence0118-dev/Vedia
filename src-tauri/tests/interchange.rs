//! An editable project must reproduce the selected sources without leaking
//! adjacent dialogue, silently losing a track, or mutating a previous delivery.
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};
use vedia_lib::{
    export_fcpxml::export_fcpxml,
    export_jianying::export_jianying_draft,
    media::{export_mp4, probe_asset, resolve_binary},
    model::{Asset, AssetKind, BgmClip, Project, Take, TakeRating},
    timeutil::new_id,
};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("Vedia 互通 {}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn cut(dir: &Path) -> Project {
    let mut project = Project::new("夜 雨 & 雾", "16:9", "25/1");
    for (name, kind) in [
        ("原片.mov", AssetKind::Video),
        ("配音.wav", AssetKind::Audio),
    ] {
        project.assets.push(Asset {
            id: name.into(),
            file_name: name.into(),
            source_path: dir.join(name).to_string_lossy().into_owned(),
            kind,
            duration_us: 1_000_000,
            width: Some(320),
            height: Some(180),
            has_audio: true,
            thumbnail_path: None,
            origin: None,
        });
    }
    let take = |id: &str, asset_id: &str, start, end| Take {
        id: id.into(),
        asset_id: asset_id.into(),
        label: id.into(),
        trim_in_us: start,
        trim_out_us: end,
        volume: 1.0,
        muted: false,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
        origin: None,
    };
    let episode = &mut project.episodes[0];
    episode.title = "第 1 集 · 雨夜".into();
    let shot = &mut episode.scenes[0].shots[0];
    shot.title = "站台".into();
    // After a through-edit a short alternate picture and the end of
    // a voice take may remain alongside the selected 400 ms picture.
    shot.picture_takes = vec![
        take("备选画面", "原片.mov", 960_000, 1_000_000),
        take("主画面", "原片.mov", 500_000, 900_000),
    ];
    shot.active_picture_id = Some("主画面".into());
    shot.voice_takes = vec![take("尾音", "配音.wav", 966_667, 1_000_000)];
    shot.active_voice_id = Some("尾音".into());
    project
}

fn draft(project: &Project, dir: &Path) -> Value {
    let result = export_jianying_draft(project, dir).unwrap();
    serde_json::from_slice(
        &fs::read(Path::new(&result.draft_dir).join("draft_content.json")).unwrap(),
    )
    .unwrap()
}

#[test]
fn short_voice_tail_ends_at_its_own_out_point_in_both_edit_lists() {
    let temp = Temp::new();
    let mut project = cut(&temp.0);
    for picture in [true, false] {
        if !picture {
            project.episodes[0].scenes[0].shots[0].active_picture_id = None;
        }
        let json = draft(&project, &temp.0);
        assert_eq!(json["duration"], if picture { 400_000 } else { 100_000 });
        let voice = &json["tracks"][1]["segments"][0];
        assert_eq!(voice["source_timerange"]["start"], 966_667);
        assert_eq!(voice["source_timerange"]["duration"], 33_333);
        assert_eq!(voice["target_timerange"]["duration"], 33_333);
        let out = temp.0.join("剪辑.fcpxml");
        export_fcpxml(&project, &out).unwrap();
        let xml = fs::read_to_string(out).unwrap();
        assert!(
            xml.contains(r#"start="966667/1000000s" duration="33333/1000000s" srcEnable="audio""#)
        );
    }
}

#[test]
fn only_an_active_video_that_needs_a_frame_hold_blocks_the_edit_lists() {
    let temp = Temp::new();
    let mut project = cut(&temp.0);
    let out = temp.0.join("剪辑.fcpxml");
    fs::write(&out, b"approved").unwrap();
    let drafts = temp.0.join("草稿");
    project.episodes[0].scenes[0].shots[0].active_picture_id = Some("备选画面".into());
    for error in [
        export_fcpxml(&project, &out).unwrap_err(),
        export_jianying_draft(&project, &drafts).unwrap_err(),
    ] {
        assert_eq!(error.code, "short_video_take");
        for detail in ["雨夜", "站台", "备选画面", "0.1 秒", "MP4"] {
            assert!(error.message.contains(detail));
        }
    }
    assert_eq!(fs::read(&out).unwrap(), b"approved");
    assert!(!drafts.exists());
    project.assets[0].kind = AssetKind::Image;
    project.assets[0].has_audio = false;
    project.episodes[0].scenes[0].shots[0].picture_takes[0].trim_out_us = 4_960_000;
    assert_eq!(
        export_fcpxml(&project, &out).unwrap().total_duration_us,
        4_000_000
    );
    let still = draft(&project, &drafts);
    assert_eq!(still["duration"], 4_000_000);
    assert_eq!(still["materials"]["videos"][0]["duration"], 4_960_000);
    let xml = fs::read_to_string(out).unwrap();
    assert!(xml.contains(r#"duration="4960000/1000000s" hasVideo="1""#));
    assert_eq!(project.assets[0].duration_us, 1_000_000);
}

#[test]
fn broken_selected_references_are_not_exported_as_gaps_or_missing_audio() {
    let temp = Temp::new();
    let out = temp.0.join("剪辑.fcpxml");
    let drafts = temp.0.join("草稿");
    for case in 0..5 {
        let mut project = cut(&temp.0);
        let episode = &mut project.episodes[0];
        let shot = &mut episode.scenes[0].shots[0];
        match case {
            0 => shot.active_picture_id = Some("不存在".into()),
            1 => shot.picture_takes[1].asset_id = "丢失".into(),
            2 => shot.voice_takes[0].asset_id = "丢失".into(),
            3 => shot.voice_takes[0].trim_out_us += 1000,
            _ => episode.bgm_clips.push(BgmClip {
                id: new_id(),
                asset_id: "丢失".into(),
                label: "雷声".into(),
                timeline_start_us: 100_000,
                trim_in_us: 0,
                trim_out_us: 200_000,
                volume: 1.0,
                muted: false,
                fade_in_us: 0,
                fade_out_us: 0,
            }),
        }
        for error in [
            export_fcpxml(&project, &out).unwrap_err(),
            export_jianying_draft(&project, &drafts).unwrap_err(),
        ] {
            assert_eq!(error.code, "invalid_clip");
            assert!(error.message.contains("雨夜"));
            assert!(error
                .message
                .contains(if case == 4 { "雷声" } else { "站台" }));
        }
        assert!(!out.exists() && !drafts.exists());
    }
}

#[test]
fn long_unicode_titles_and_repeated_exports_keep_distinct_usable_drafts() {
    let temp = Temp::new();
    let mut project = cut(&temp.0);
    project.name = format!("...分镜\0{}", "雨巷🎬".repeat(60));
    project.episodes[0].title = "终章\r\n回放 / 萤火".into();
    let first = export_jianying_draft(&project, &temp.0).unwrap();
    let original = Path::new(&first.draft_dir).join("draft_content.json");
    fs::write(&original, b"manually revised").unwrap();
    let second = export_jianying_draft(&project, &temp.0).unwrap();
    let second = Path::new(&second.draft_dir);
    let name = second.file_name().unwrap().to_str().unwrap();
    assert!(name.len() <= 255 && name.starts_with("分镜") && name.ends_with("萤火_2"));
    assert!(!name.chars().any(char::is_control));
    let file =
        |file| serde_json::from_slice::<Value>(&fs::read(second.join(file)).unwrap()).unwrap();
    let meta = file("draft_meta_info.json");
    let content = file("draft_content.json");
    assert_eq!(meta["draft_name"], name);
    assert_eq!(meta["draft_id"], content["id"]);
    assert_eq!(meta["draft_fold_path"], second.to_str().unwrap());
    assert_eq!(fs::read(original).unwrap(), b"manually revised");
}

// Exact integer units shared by microseconds and 30000/1001 picture frames.
fn ticks(line: &str, attr: &str) -> i64 {
    let value = line
        .split_once(&format!(" {attr}=\""))
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0
        .strip_suffix('s')
        .unwrap();
    let (n, d) = value.split_once('/').unwrap_or((value, "1"));
    let den = d.parse::<i64>().unwrap();
    assert_eq!(3_000_000 % den, 0);
    n.parse::<i64>().unwrap() * (3_000_000 / den)
}

#[test]
fn repeated_photo_resources_cover_the_latest_frame_rounded_hold() {
    let temp = Temp::new();
    let path = temp.0.join("照片.fcpxml");
    for (rate, first, second) in [
        ("25", 120_000, 101_000),
        ("30000/1001", 100_100, 117_000),
        ("3000000000/100100000", 100_100, 117_000),
    ] {
        let mut project = cut(&temp.0);
        project.settings.fps = rate.into();
        let image = &mut project.assets[0];
        image.kind = AssetKind::Image;
        image.has_audio = false;
        image.file_name = "剧照.jpg".into();
        image.source_path = temp.0.join(&image.file_name).to_string_lossy().into_owned();
        let shots = &mut project.episodes[0].scenes[0].shots;
        shots[0].active_voice_id = None;
        let take = &mut shots[0].picture_takes[1];
        take.trim_in_us = 0;
        take.trim_out_us = first;
        let mut later = shots[0].clone();
        later.id = new_id();
        let take = &mut later.picture_takes[1];
        take.id = new_id();
        later.active_picture_id = Some(take.id.clone());
        take.trim_in_us = 1_000_000;
        take.trim_out_us = take.trim_in_us + second;
        shots.push(later);

        let original = serde_json::to_vec(&project).unwrap();
        let exported = export_fcpxml(&project, &path).unwrap();
        assert_eq!(exported.clip_count, 2);
        assert_eq!(original, serde_json::to_vec(&project).unwrap());
        let xml = fs::read_to_string(&path).unwrap();
        assert_eq!(xml.matches("<asset id=").count(), 1);
        let resource = xml.lines().find(|l| l.contains("<asset id=")).unwrap();
        let end = xml
            .lines()
            .filter(|l| l.contains("<asset-clip ref="))
            .map(|line| ticks(line, "start") + ticks(line, "duration"))
            .max()
            .unwrap();
        assert!(end > 3 * (1_000_000 + second));
        assert_eq!(ticks(resource, "duration"), end);
        if rate != "25" {
            assert!(xml.contains(r#"frameDuration="1001/30000s""#));
        }
    }
}

#[test]
fn fcpxml_leaves_unrelated_read_only_files_and_offline_sources_intact() {
    let temp = Temp::new();
    let path = temp.0.join("已有.fcpxml");
    let mut project = cut(&temp.0);
    fs::write(&path, "审片意见").unwrap();
    let initial = fs::metadata(&path).unwrap().permissions();
    let mut locked = initial.clone();
    locked.set_readonly(true);
    fs::set_permissions(&path, locked).unwrap();
    assert_eq!(
        export_fcpxml(&project, &path).unwrap_err().code,
        "invalid_output"
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "审片意见");
    fs::set_permissions(&path, initial).unwrap();
    let missing = temp.0.join("离线.fcpxml");
    let mut inactive = project.assets[0].clone();
    inactive.id = new_id();
    inactive.source_path = missing.to_string_lossy().into_owned();
    project.assets.push(inactive);
    assert_eq!(
        export_fcpxml(&project, &missing).unwrap_err().code,
        "source_conflict"
    );
    assert!(!missing.exists());
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 1);
}

#[test]
fn consecutive_voice_tails_follow_sample_time_across_fractional_frames_and_a_gap() {
    let temp = Temp::new();
    let dir = &temp.0;
    let mut project = cut(dir);
    project.settings.fps = "30000/1001".into();
    project.settings.width = 320;
    project.settings.height = 180;
    let ffmpeg = resolve_binary("ffmpeg").unwrap();
    for asset in &mut project.assets {
        let path = PathBuf::from(&asset.source_path);
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(["-nostdin", "-v", "error", "-f", "lavfi", "-i"]);
        if asset.kind == AssetKind::Audio {
            // Every line has a 20 ms tone ONLY at its very end. Clamping
            // the fifth line to its picture used to lose the entire tone.
            cmd.args([
                "sine=f=600:r=48000:d=0.02,adelay=980:all=1",
                "-c:a",
                "pcm_s16le",
            ]);
        } else {
            cmd.args([
                "color=blue:s=320x180:r=24:d=1,select='not(between(n,6,10))'",
                "-fps_mode",
                "passthrough",
                "-c:v",
                "mpeg4",
                "-threads:v",
                "1",
            ]);
        }
        assert!(cmd.arg(&path).status().unwrap().success());
        let id = asset.id.clone();
        *asset = probe_asset(&path, dir).unwrap();
        asset.id = id;
    }
    // Exactly 90 video frames overall, with off-grid internal boundaries.
    let lengths = [
        371_290, 457_890, 439_965, 620_030, 325_555, 334_444, 453_826,
    ];
    assert_eq!(lengths.iter().sum::<i64>(), 3_003_000);
    let scene = &mut project.episodes[0].scenes[0];
    let template = scene.shots[0].clone();
    scene.shots.clear();
    for (index, length) in lengths.into_iter().enumerate() {
        let mut shot = template.clone();
        shot.number = index as u32 + 1;
        shot.id = new_id();
        let mut voice = shot.voice_takes.remove(0);
        voice.id = new_id();
        voice.trim_in_us = 1_000_000 - length;
        shot.active_voice_id = Some(voice.id.clone());
        shot.voice_takes.push(voice);
        let mut picture = shot.picture_takes.pop().unwrap();
        shot.picture_takes.clear();
        shot.active_picture_id = None;
        if index != 4 {
            picture.id = new_id();
            picture.trim_in_us = 135_021;
            picture.trim_out_us = picture.trim_in_us + length;
            shot.active_picture_id = Some(picture.id.clone());
            shot.picture_takes.push(picture);
        }
        scene.shots.push(shot);
    }
    let xml = dir.join("交接.fcpxml");
    export_fcpxml(&project, &xml).unwrap();
    let xml = fs::read_to_string(xml).unwrap();
    let json = draft(&project, dir);
    let voices = json["tracks"][1]["segments"].as_array().unwrap();
    assert_eq!(voices.len(), lengths.len());
    let movie = dir.join("参考.mp4");
    export_mp4(&project, &movie).unwrap();
    let decoded = Command::new(ffmpeg)
        .args(["-nostdin", "-v", "error", "-i"])
        .arg(movie)
        .args(["-vn", "-ar", "48000", "-ac", "1", "-f", "s16le", "-"])
        .output()
        .unwrap();
    assert!(decoded.status.success());
    let samples = decoded.stdout.as_chunks::<2>().0;
    let mut parent = (0, 0, 0);
    let (mut index, mut end, mut parent_count) = (0, 0, 0);
    let mut linked_before_cut = false;
    for line in xml.lines().map(str::trim) {
        if line.contains(r#"lane="-1""#) {
            let (start, stop, source) = parent;
            let absolute = start + ticks(line, "offset") - source;
            let length = ticks(line, "duration");
            assert!((start..stop).contains(&absolute));
            assert_eq!(absolute, 3 * end, "overlap or gap before line {index}");
            assert_eq!(length, 3 * lengths[index]);
            assert_eq!(ticks(line, "start") + length, 3_000_000);
            let target = &voices[index]["target_timerange"];
            assert_eq!(target["start"], end);
            assert_eq!(target["duration"], lengths[index]);
            linked_before_cut |= parent_count <= index;
            end += lengths[index];
            let at = ((end * 48 + 500) / 1000) as usize;
            let peak = |a, b| {
                samples[at - a..at - b]
                    .iter()
                    .map(|&s| i16::from_le_bytes(s).unsigned_abs())
                    .max()
                    .unwrap()
            };
            assert!(
                peak(1920, 1440) < 250 && peak(720, 240) > 1200,
                "line {index}"
            );
            index += 1;
        } else if line.starts_with("<asset-clip ") || line.starts_with("<gap ") {
            let start = ticks(line, "offset");
            parent = (start, start + ticks(line, "duration"), ticks(line, "start"));
            parent_count += 1;
        }
    }
    assert_eq!(index, lengths.len());
    assert!(linked_before_cut);
}

#[test]
fn repeated_rotated_movie_keeps_independent_edits_and_exact_frame_boundaries() {
    use std::collections::HashSet;
    let temp = Temp::new();
    let dir = &temp.0;
    let mut project = cut(dir);
    let ffmpeg = resolve_binary("ffmpeg").unwrap();
    let src = dir.join("横拍.mov");
    let mut command = Command::new(&ffmpeg);
    command.args([
        "-nostdin",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=240x180:r=24:d=2,setsar=4/3,select='not(between(n,8,10))'",
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000:d=2",
        "-fps_mode",
        "passthrough",
        "-c:v",
        "mpeg4",
        "-threads:v",
        "1",
        "-c:a",
        "pcm_s16le",
    ]);
    assert!(command.arg(&src).status().unwrap().success());
    for asset in &mut project.assets {
        let path = PathBuf::from(&asset.source_path);
        let mut cmd = Command::new(&ffmpeg);
        cmd.args(["-nostdin", "-v", "error"]);
        if asset.kind == AssetKind::Video {
            cmd.args(["-display_rotation", "90", "-i"])
                .arg(&src)
                .args(["-c", "copy"]);
        } else {
            cmd.args([
                "-f",
                "lavfi",
                "-i",
                "sine=f=880:r=44100:d=2",
                "-c:a",
                "pcm_s16le",
            ]);
        }
        assert!(cmd.arg(&path).status().unwrap().success());
        let id = asset.id.clone();
        *asset = probe_asset(&path, dir).unwrap();
        asset.id = id;
    }
    assert_eq!(project.assets[0].width, Some(180));
    assert_eq!(project.assets[0].height, Some(320));
    project.settings.fps = "30000/1001".into();
    project.settings.width = 180;
    project.settings.height = 320;
    project.settings.aspect = "9:16".into();
    let ep = &mut project.episodes[0];
    let scene = &mut ep.scenes[0];
    let template = scene.shots.remove(0);
    for i in 0..19 {
        let mut shot = template.clone();
        shot.number = i as u32 + 1;
        shot.id = new_id();
        shot.dialogue_text = format!(" 雨停了。\n第 {i} 句 <&> 🎬 ");
        shot.subtitle_enabled = i % 3 != 0;
        let picture = &mut shot.picture_takes[1];
        picture.trim_in_us = [11_000, 365_000, 891_017][i % 3];
        picture.trim_out_us = picture.trim_in_us + [121_000, 167_119, 208_511][i % 3];
        picture.volume = 0.5;
        picture.muted = i % 4 == 0;
        let voice = &mut shot.voice_takes[0];
        voice.trim_in_us = 200_000;
        voice.trim_out_us = voice.trim_in_us + [33_333, 700_999][i % 2];
        voice.muted = i % 5 == 0;
        scene.shots.push(shot);
    }
    for start in [100_000, 500_000] {
        ep.bgm_clips.push(BgmClip {
            id: new_id(),
            asset_id: "配音.wav".into(),
            label: "提示音".into(),
            timeline_start_us: start,
            trim_in_us: 20_000,
            trim_out_us: 810_000,
            volume: 0.25,
            muted: false,
            fade_in_us: 150_000,
            fade_out_us: 120_000,
        });
    }
    let reference = project.assemble_active_episode();
    let json = draft(&project, dir);
    let out = dir.join("时间线.fcpxml");
    let exported = export_fcpxml(&project, &out).unwrap();
    let xml = fs::read_to_string(out).unwrap();
    assert_eq!(exported.clip_count, reference.len());
    assert_eq!(xml.matches("<asset id=").count(), 2);
    assert_eq!(xml.matches("lane=\"-1\"").count(), reference.len());
    assert!(xml.contains("lane=\"-2\"") && xml.contains("lane=\"-3\""));
    let mut spine = xml
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("<asset-clip ") && !l.contains(" lane="));
    let tracks = &json["tracks"];
    assert_eq!(tracks.as_array().unwrap().len(), 5);
    let mut ids = HashSet::new();
    for (i, shot) in reference.iter().enumerate() {
        let line = spine.next().unwrap();
        let start = shot.timeline_start_us;
        let frame = |us: i64| (3 * us + 50_050) / 100_100;
        let stop = start + shot.duration_us;
        assert_eq!(ticks(line, "offset"), frame(start) * 100_100);
        assert_eq!(
            ticks(line, "duration"),
            (frame(stop) - frame(start)) * 100_100
        );
        let video = &json["materials"]["videos"][i];
        assert_eq!(video["width"], 180);
        assert_eq!(video["height"], 320);
        for (track, material, take) in [
            (0, video, shot.picture_take.as_ref().unwrap()),
            (
                1,
                &json["materials"]["audios"][i],
                shot.voice_take.as_ref().unwrap(),
            ),
        ] {
            let segment = &tracks[track]["segments"][i];
            let duration = (take.trim_out_us - take.trim_in_us).min(shot.duration_us);
            assert!(ids.insert(material["id"].as_str().unwrap()));
            assert!(ids.insert(segment["id"].as_str().unwrap()));
            assert_eq!(segment["material_id"], material["id"]);
            assert_eq!(segment["source_timerange"]["start"], take.trim_in_us);
            assert_eq!(segment["source_timerange"]["duration"], duration);
            assert_eq!(segment["target_timerange"]["start"], start);
            assert_eq!(segment["target_timerange"]["duration"], duration);
            assert_eq!(
                segment["volume"],
                if take.muted {
                    0.0
                } else {
                    f64::from(take.volume)
                }
            );
        }
    }
    assert!(spine.next().is_none());
    let subtitles = json["materials"]["texts"].as_array().unwrap();
    let expected: Vec<_> = reference.iter().filter(|s| s.subtitle_enabled).collect();
    assert_eq!(subtitles.len(), expected.len());
    assert_eq!(xml.matches("<title ref=").count(), expected.len());
    for (s, shot) in subtitles.iter().zip(expected) {
        let content: Value = serde_json::from_str(s["content"].as_str().unwrap()).unwrap();
        assert_eq!(content["text"], shot.dialogue_text.trim());
    }
    assert_eq!(
        json["materials"]["audio_fades"].as_array().unwrap().len(),
        2
    );
    assert_ne!(
        tracks[2]["segments"][0]["extra_material_refs"][0],
        tracks[3]["segments"][0]["extra_material_refs"][0]
    );
}
