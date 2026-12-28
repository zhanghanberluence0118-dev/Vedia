use std::{fs, path::PathBuf};
use vedia_lib::{
    export_fcpxml::export_fcpxml,
    export_jianying::export_jianying_draft,
    model::{Asset, AssetKind, BgmClip, Project, Take, TakeRating},
    timeutil::{frame_at, frames_to_fcpxml, new_id},
};

struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn take(id: &str, asset: &str, inn: i64, out: i64, volume: f32) -> Take {
    Take {
        id: id.into(),
        asset_id: asset.into(),
        label: id.into(),
        trim_in_us: inn,
        trim_out_us: out,
        volume,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: "2026-12-17T00:00:00Z".into(),
    }
}

fn asset(id: &str, path: &str, kind: AssetKind, duration: i64, w: u32, h: u32, audio: bool) -> Asset {
    Asset {
        id: id.into(),
        source_path: path.into(),
        file_name: PathBuf::from(path)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned(),
        kind,
        duration_us: duration,
        width: Some(w),
        height: Some(h),
        has_audio: audio,
        thumbnail_path: None,
        peaks_path: None,
    }
}

fn sample_project(aspect: &str, fps: &str) -> Project {
    let mut project = Project::new("导出校验 & 样片", aspect, fps);
    project.assets.extend([
        asset(
            "pic",
            "/tmp/镜头 A & 夜戏.mp4",
            AssetKind::Video,
            5_000_000,
            1080,
            1920,
            true,
        ),
        asset(
            "voice",
            "/tmp/配音 1.wav",
            AssetKind::Audio,
            4_000_000,
            0,
            0,
            true,
        ),
        asset(
            "bgm",
            "/tmp/配乐#主题.wav",
            AssetKind::Audio,
            8_000_000,
            0,
            0,
            true,
        ),
    ]);
    {
        let shot = &mut project.episodes[0].scenes[0].shots[0];
        shot.dialogue_text = "今夜注定不平静 & 雨更大。".into();
        shot.picture_takes
            .push(take("t1", "pic", 400_000, 3_400_000, 0.8));
        shot.active_picture_id = Some("t1".into());
        shot.voice_takes
            .push(take("v1", "voice", 200_000, 2_200_000, 1.25));
        shot.active_voice_id = Some("v1".into());
    }
    project.episodes[0].scenes[0]
        .shots
        .push(vedia_lib::model::Shot::new(2, "黑场镜头"));
    project.episodes[0].scenes[0].shots[1].dialogue_text = "黑场也要保住字幕。".into();
    project.episodes[0].scenes[0]
        .shots
        .push(vedia_lib::model::Shot::new(3, "只有配音"));
    {
        let shot = &mut project.episodes[0].scenes[0].shots[2];
        shot.voice_takes
            .push(take("v2", "voice", 0, 1_500_000, 1.0));
        shot.active_voice_id = Some("v2".into());
        shot.dialogue_text = "只有声音。".into();
    }
    project.episodes[0].bgm_clips.push(BgmClip {
        id: "m1".into(),
        asset_id: "bgm".into(),
        label: "主题配乐".into(),
        timeline_start_us: 0,
        trim_in_us: 1_000_000,
        trim_out_us: 6_000_000,
        volume: 0.25,
        muted: false,
    });
    project
}

fn attr<'a>(xml: &'a str, tag_start: &str, name: &str) -> &'a str {
    let start = xml.find(tag_start).unwrap_or_else(|| panic!("missing {tag_start}"));
    let slice = &xml[start..];
    let key = format!("{name}=\"");
    let from = slice.find(&key).unwrap() + key.len();
    let to = slice[from..].find('"').unwrap();
    &slice[from..from + to]
}

#[test]
fn jianying_and_fcpxml_keep_canvas_timing_audio_and_paths() {
    let tmp = Temp(std::env::temp_dir().join(format!("vedia-export-{}", new_id())));
    fs::create_dir_all(&tmp.0).unwrap();

    for (aspect, width, height, fps) in [
        ("9:16", 1080, 1920, "25/1"),
        ("16:9", 1920, 1080, "30/1"),
        ("1:1", 1080, 1080, "30000/1001"),
    ] {
        let project = sample_project(aspect, fps);
        let assembled = project.assemble_active_episode();
        assert_eq!(assembled.len(), 3);
        assert_eq!(assembled[0].duration_us, 3_000_000);
        assert!(assembled[1].picture_take.is_none());
        assert_eq!(assembled[1].duration_us, 3_000_000);
        assert!(assembled[2].picture_take.is_none());
        assert_eq!(assembled[2].duration_us, 1_500_000);

        let jy = export_jianying_draft(&project, &tmp.0).unwrap();
        let draft: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(PathBuf::from(&jy.draft_dir).join("draft_content.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(draft["canvas_config"]["width"], width);
        assert_eq!(draft["canvas_config"]["height"], height);
        assert_eq!(draft["canvas_config"]["ratio"], aspect);
        let fps_f = draft["fps"].as_f64().unwrap();
        let (n, d) = if fps == "30000/1001" {
            (30000.0, 1001.0)
        } else if fps == "30/1" {
            (30.0, 1.0)
        } else {
            (25.0, 1.0)
        };
        assert!((fps_f - n / d).abs() < 0.001);

        let video = &draft["tracks"][0]["segments"][0];
        assert_eq!(
            video["source_timerange"]["start"].as_i64().unwrap(),
            vedia_lib::timeutil::snap_us(400_000, fps)
        );
        assert!((video["volume"].as_f64().unwrap() - 0.8).abs() < 0.001);
        let video_start = video["target_timerange"]["start"].as_i64().unwrap();
        let video_dur = video["target_timerange"]["duration"].as_i64().unwrap();
        assert_eq!(frame_at(video_start, fps), 0);
        assert_eq!(
            frame_at(video_start + video_dur, fps) - frame_at(video_start, fps),
            frame_at(3_000_000, fps)
        );

        let texts = draft["materials"]["texts"].as_array().unwrap();
        assert_eq!(texts.len(), 3);
        let content: serde_json::Value =
            serde_json::from_str(texts[0]["content"].as_str().unwrap()).unwrap();
        assert_eq!(content["text"], "今夜注定不平静 & 雨更大。");

        let audios = draft["materials"]["audios"].as_array().unwrap();
        assert!(audios.iter().any(|a| a["path"] == "/tmp/配音 1.wav"));
        assert!(audios.iter().any(|a| a["path"] == "/tmp/配乐#主题.wav"));
        let voice_track = draft["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| {
                t["type"] == "audio"
                    && t["segments"][0]["volume"]
                        .as_f64()
                        .is_some_and(|v| (v - 1.25).abs() < 0.001)
            })
            .expect("voice track");
        assert_eq!(
            voice_track["segments"][0]["source_timerange"]["start"]
                .as_i64()
                .unwrap(),
            vedia_lib::timeutil::snap_us(200_000, fps)
        );
        let music_track = draft["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| {
                t["type"] == "audio"
                    && t["segments"][0]["volume"]
                        .as_f64()
                        .is_some_and(|v| (v - 0.25).abs() < 0.001)
            })
            .expect("music track");
        assert_eq!(
            music_track["segments"][0]["source_timerange"]["start"]
                .as_i64()
                .unwrap(),
            vedia_lib::timeutil::snap_us(1_000_000, fps)
        );
        assert_eq!(jy.video_segments, 1);
        assert_eq!(jy.subtitle_segments, 3);

        let xml_name = format!("{aspect}-{fps}.fcpxml").replace(['/', ':'], "-");
        let xml_path = tmp.0.join(xml_name);
        export_fcpxml(&project, &xml_path).unwrap();
        let xml = fs::read_to_string(&xml_path).unwrap();
        assert!(xml.contains("<fcpxml version=\"1.10\">"));
        assert!(xml.contains(&format!("width=\"{width}\"")));
        assert!(xml.contains(&format!("height=\"{height}\"")));
        let (fn_, fd) = if fps == "30000/1001" {
            (30000, 1001)
        } else if fps == "30/1" {
            (30, 1)
        } else {
            (25, 1)
        };
        assert!(xml.contains(&format!("frameDuration=\"{fd}/{fn_}s\"")));
        assert!(xml.contains("file:///tmp/%E9%95%9C%E5%A4%B4%20A%20%26%20%E5%A4%9C%E6%88%8F.mp4"));
        assert!(xml.contains("file:///tmp/%E9%85%8D%E4%B9%90%23%E4%B8%BB%E9%A2%98.wav"));
        assert!(xml.contains("今夜注定不平静 &amp; 雨更大。"));
        assert!(xml.contains("<gap "));
        assert!(xml.contains("黑场镜头"));
        assert!(xml.contains("lane=\"-1\""));
        assert!(xml.contains(&format!(
            "offset=\"{}\"",
            frames_to_fcpxml(frame_at(400_000, fps), fps)
        )));
        assert!(xml.contains("adjust-volume"));
        let seq_dur = attr(&xml, "<sequence ", "duration");
        let total = assembled.iter().map(|s| s.duration_us).sum::<i64>();
        assert_eq!(seq_dur, frames_to_fcpxml(frame_at(total, fps).max(1), fps));
        assert!(!xml.contains("/1000000s"));
    }
}

#[test]
fn fcpxml_escapes_reserved_uri_characters() {
    let mut project = Project::new("路径", "16:9", "25/1");
    project.assets.push(asset(
        "a1",
        "/Users/test/clip #1 & 夜.mp4",
        AssetKind::Video,
        2_000_000,
        1920,
        1080,
        false,
    ));
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    shot.picture_takes
        .push(take("t1", "a1", 0, 2_000_000, 1.0));
    shot.active_picture_id = Some("t1".into());
    let out = std::env::temp_dir().join(format!("vedia-uri-{}.fcpxml", new_id()));
    export_fcpxml(&project, &out).unwrap();
    let xml = fs::read_to_string(&out).unwrap();
    assert!(xml.contains("file:///Users/test/clip%20%231%20%26%20%E5%A4%9C.mp4"));
    let _ = fs::remove_file(&out);
}
