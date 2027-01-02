use crate::archive::browser::OutputStage;
use crate::error::VediaError;
use crate::media::interchange;
use crate::model::{AssetKind, Project};
use crate::timeutil::{new_id, parse_fps};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, Serialize)]
pub struct JianyingExportResult {
    pub draft_dir: String,
    pub video_segments: usize,
    pub audio_segments: usize,
    pub subtitle_segments: usize,
    pub total_duration_us: i64,
}

// Preserve an independent material ID per cut, including repeated movies.
// Borrow paths and clip transforms, and serialize the timeline once.
// Building nested JSON Values here used to copy every segment several times.
#[derive(Serialize)]
struct Draft<'a> {
    canvas_config: Value,
    duration: i64,
    fps: f64,
    id: String,
    materials: Materials<'a>,
    name: String,
    new_version: &'static str,
    tracks: Vec<Track<'a>>,
    version: u32,
}

#[derive(Serialize, Default)]
struct Materials<'a> {
    audio_fades: Vec<Value>,
    audios: Vec<Audio<'a>>,
    texts: Vec<Subtitle<'a>>,
    videos: Vec<Video<'a>>,
}

#[derive(Serialize)]
struct Video<'a> {
    duration: i64,
    has_audio: bool,
    height: u32,
    id: String,
    material_name: &'a str,
    path: &'a str,
    #[serde(rename = "type")]
    kind: &'static str,
    width: u32,
}

#[derive(Serialize)]
struct Audio<'a> {
    duration: i64,
    id: String,
    name: &'a str,
    path: &'a str,
    #[serde(rename = "type")]
    kind: &'static str,
}

#[derive(Serialize)]
struct Subtitle<'a> {
    alignment: u8,
    #[serde(serialize_with = "rich_text")]
    content: &'a str,
    font_size: f64,
    id: String,
    #[serde(rename = "type")]
    kind: &'static str,
}

// Jianying embeds a second JSON string. Encode one title at a time, including
// any quotes and line breaks, instead of retaining an escaped copy of each.
fn rich_text<S: serde::Serializer>(text: &str, serializer: S) -> Result<S::Ok, S::Error> {
    let content = json!({
        "text": text,
        "styles": [{
            "fill": {
                "alpha": 1.0,
                "content": {
                    "render_type": "solid",
                    "solid": { "alpha": 1.0, "color": [1.0, 1.0, 1.0] }
                }
            },
            "range": [0, text.chars().count()],
            "size": 8.0
        }]
    });
    serializer.serialize_str(&content.to_string())
}

fn id() -> String {
    let mut id = new_id();
    id.make_ascii_uppercase();
    id
}

#[derive(Serialize)]
struct Track<'a> {
    attribute: u8,
    flag: u8,
    id: String,
    segments: Vec<Segment<'a>>,
    #[serde(rename = "type")]
    kind: &'static str,
}

impl<'a> Track<'a> {
    fn new(kind: &'static str, segments: Vec<Segment<'a>>) -> Self {
        Self {
            attribute: 0,
            flag: 0,
            id: id(),
            segments,
            kind,
        }
    }
}

#[derive(Serialize)]
struct Span {
    duration: i64,
    start: i64,
}

#[derive(Serialize)]
struct Segment<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    clip: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extra_material_refs: Option<Vec<String>>,
    id: String,
    material_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_timerange: Option<Span>,
    #[serde(skip_serializing_if = "Option::is_none")]
    speed: Option<f64>,
    target_timerange: Span,
    visible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    volume: Option<f64>,
}

impl Segment<'_> {
    fn new(start: i64, duration: i64) -> Self {
        Self {
            clip: None,
            extra_material_refs: None,
            id: id(),
            material_id: id(),
            source_timerange: None,
            speed: None,
            target_timerange: Span { start, duration },
            visible: true,
            volume: None,
        }
    }
    fn media(start: i64, duration: i64, source: i64, volume: f32) -> Self {
        Self {
            source_timerange: Some(Span {
                start: source,
                duration,
            }),
            speed: Some(1.0),
            volume: Some(f64::from(volume)),
            ..Self::new(start, duration)
        }
    }
}

/// Export active episode as a JianyingPro / CapCut draft directory
/// (`draft_content.json` + `draft_meta_info.json`), referencing original local files
/// with zero-copy absolute paths.
pub fn export_jianying_draft(
    project: &Project,
    parent_dir: &Path,
) -> Result<JianyingExportResult, VediaError> {
    let empty = || VediaError::new("empty_episode", "当前集没有镜头，无法导出剪映草稿。");
    let ep = project.active_episode().ok_or_else(empty)?;
    let timeline = interchange::timeline(project, ep)?;
    if timeline.shots.is_empty() {
        return Err(empty());
    }
    let (fps_n, fps_d) = parse_fps(&project.settings.fps);
    let total_duration_us = timeline.duration_us;
    let video_transform = json!({
        "alpha": 1.0,
        "flip": { "horizontal": false, "vertical": false },
        "rotation": 0.0,
        "scale": { "x": 1.0, "y": 1.0 },
        "transform": { "x": 0.0, "y": 0.0 }
    });
    let text_transform = json!({
        "alpha": 1.0,
        "scale": { "x": 1.0, "y": 1.0 },
        "transform": { "x": 0.0, "y": -0.78 }
    });
    let mut materials = Materials::default();
    let mut video_segments = Vec::new();
    let mut voice_segments = Vec::new();
    let mut text_segments = Vec::new();
    for shot in &timeline.shots {
        let start = shot.timeline_start_us;
        if let Some(picture) = shot.picture {
            let take = picture.take;
            let asset = picture.asset;
            let mut segment = Segment::media(
                start,
                shot.duration_us,
                take.trim_in_us,
                if take.muted { 0.0 } else { take.volume },
            );
            segment.clip = Some(&video_transform);
            materials.videos.push(Video {
                id: segment.material_id.clone(),
                kind: if asset.kind == AssetKind::Image {
                    "photo"
                } else {
                    "video"
                },
                path: &asset.source_path,
                material_name: &asset.file_name,
                duration: picture.source_duration_us,
                width: asset.width.unwrap_or(project.settings.width),
                height: asset.height.unwrap_or(project.settings.height),
                has_audio: asset.has_audio,
            });
            video_segments.push(segment);
        }

        if let Some(voice) = shot.voice {
            let take = voice.take;
            // A short voice tail keeps its out-point even on a longer shot.
            let duration = (take.trim_out_us - take.trim_in_us).min(shot.duration_us);
            let segment = Segment::media(
                start,
                duration,
                take.trim_in_us,
                if take.muted { 0.0 } else { take.volume },
            );
            materials.audios.push(Audio {
                id: segment.material_id.clone(),
                kind: "extract_music",
                path: &voice.asset.source_path,
                name: &voice.asset.file_name,
                duration: voice.source_duration_us,
            });
            voice_segments.push(segment);
        }

        if let Some(text) = shot.subtitle {
            let mut segment = Segment::new(start, shot.duration_us);
            segment.clip = Some(&text_transform);
            materials.texts.push(Subtitle {
                id: segment.material_id.clone(),
                kind: "subtitle",
                content: text,
                font_size: 8.0,
                alignment: 1,
            });
            text_segments.push(segment);
        }
    }

    let mut tracks = vec![Track::new("video", video_segments)];
    if !voice_segments.is_empty() {
        tracks.push(Track::new("audio", voice_segments));
    }
    // Overlapping music cues need independent tracks and fades.
    for cue in &timeline.music {
        let bgm = cue.clip;
        let duration = cue.duration_us;
        let mut segment =
            Segment::media(bgm.timeline_start_us, duration, bgm.trim_in_us, bgm.volume);
        materials.audios.push(Audio {
            id: segment.material_id.clone(),
            kind: "music",
            path: &cue.asset.source_path,
            name: &cue.asset.file_name,
            duration: cue.asset.duration_us,
        });
        let mut refs = Vec::new();
        let (head, tail) = bgm.fades(duration);
        if head > 0 || tail > 0 {
            let fade_id = id();
            materials.audio_fades.push(json!({
                "id": fade_id,
                "type": "audio_fade",
                "fade_type": 0,
                "fade_in_duration": head,
                "fade_out_duration": tail
            }));
            refs.push(fade_id);
        }
        segment.extra_material_refs = Some(refs);
        tracks.push(Track::new("audio", vec![segment]));
    }
    if !text_segments.is_empty() {
        tracks.push(Track::new("text", text_segments));
    }

    let parent = std::path::absolute(parent_dir).map_err(|_| draft_error())?;
    fs::create_dir_all(&parent).map_err(|_| draft_error())?;
    let base = draft_name(&project.name, &ep.title);
    let mut draft = Draft {
        id: id(),
        version: 360000,
        new_version: "110.0.0",
        name: String::new(),
        fps: fps_n as f64 / fps_d as f64,
        duration: total_duration_us,
        canvas_config: json!({
            "width": project.settings.width,
            "height": project.settings.height,
            "ratio": project.settings.aspect
        }),
        materials,
        tracks,
    };
    let now_us = chrono::Utc::now().timestamp_micros();
    // Another editor may claim the same name between the initial check
    // and the publish. Never write into that directory, even if it is empty.
    let mut suffix = 0u32;
    let draft_dir = loop {
        suffix = suffix.checked_add(1).ok_or_else(draft_error)?;
        let name = if suffix == 1 {
            base.clone()
        } else {
            format!("{base}_{suffix}")
        };
        let dir = parent.join(&name);
        match fs::symlink_metadata(&dir) {
            Ok(_) => continue,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(draft_error()),
        }
        draft.name = name;
        let metadata = json!({
            "draft_id": draft.id,
            "draft_name": draft.name,
            "draft_fold_path": dir.to_string_lossy(),
            "draft_root_path": parent.to_string_lossy(),
            "tm_draft_create": now_us,
            "tm_draft_modified": now_us,
            "tm_duration": total_duration_us,
            "draft_removable_storage_device": ""
        });
        match write_draft(&dir, &draft, &metadata) {
            Ok(()) => break dir,
            Err(_) if fs::symlink_metadata(&dir).is_ok() => continue,
            Err(error) => return Err(error),
        }
    };
    Ok(JianyingExportResult {
        draft_dir: draft_dir.to_string_lossy().into_owned(),
        video_segments: draft.materials.videos.len(),
        audio_segments: draft.materials.audios.len(),
        subtitle_segments: draft.materials.texts.len(),
        total_duration_us,
    })
}

fn draft_name(title: &str, episode: &str) -> String {
    let mut title = sanitize_name(title);
    let mut episode = sanitize_name(episode);
    // Leave room for the separator and numeric suffix on filesystems
    // with 255-byte names. Retain both names without splitting UTF-8.
    const BUDGET: usize = 230;
    episode.truncate(episode.floor_char_boundary(BUDGET - title.len().min(BUDGET / 2)));
    title.truncate(title.floor_char_boundary(BUDGET - episode.len()));
    format!("{title}_{episode}")
}

fn draft_error() -> VediaError {
    VediaError::new(
        "io_error",
        "未能保存完整的剪映草稿。请检查可用空间和文件夹权限，或改存到本机文件夹。",
    )
}

// Make the two JSON files visible together. Until then, the shared stage
// tracks only files created here, and never removes another editor's changes.
fn write_draft(
    dir: &Path,
    content: &impl Serialize,
    metadata: &impl Serialize,
) -> Result<(), VediaError> {
    fn write(
        stage: &mut OutputStage,
        name: &str,
        document: &impl Serialize,
    ) -> Result<(), VediaError> {
        let file = stage.create(name).map_err(|_| draft_error())?;
        let mut writer = BufWriter::with_capacity(64 * 1024, file);
        serde_json::to_writer_pretty(&mut writer, document).map_err(|_| draft_error())?;
        writer
            .flush()
            .and_then(|_| writer.get_ref().sync_all())
            .map_err(|_| draft_error())?;
        stage.seal(writer.get_ref()).map_err(|_| draft_error())
    }
    let parent = dir.parent().ok_or_else(draft_error)?;
    let mut stage = OutputStage::new(parent).map_err(|_| draft_error())?;
    write(&mut stage, "draft_content.json", content)?;
    write(&mut stage, "draft_meta_info.json", metadata)?;
    stage
        .publish_dir(dir, &AtomicBool::new(false))
        .map_err(|_| draft_error())
}

fn sanitize_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c.is_whitespace() || c == '.');
    if trimmed.is_empty() {
        "VediaDraft".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Asset, Take, TakeRating};

    #[test]
    fn failed_second_file_removes_only_our_own_incomplete_timeline() {
        let root = std::env::temp_dir().join(new_id());
        let dir = root.join(draft_name("剪辑", "同名"));
        fs::create_dir_all(&dir).unwrap();
        let occupied = dir.join("draft_meta_info.json");
        fs::write(&occupied, b"another writer").unwrap();
        let error = write_draft(&dir, &json!({"duration":1}), &json!({})).unwrap_err();
        assert_eq!(error.code, "io_error");
        assert_eq!(fs::read(occupied).unwrap(), b"another writer");
        assert!(!dir.join("draft_content.json").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_second_document_leaves_no_visible_or_private_directory() {
        struct Interrupted;
        impl Serialize for Interrupted {
            fn serialize<S: serde::Serializer>(&self, _: S) -> Result<S::Ok, S::Error> {
                Err(serde::ser::Error::custom(
                    "simulated interrupted metadata write",
                ))
            }
        }
        let root = std::env::temp_dir().join(new_id());
        fs::create_dir(&root).unwrap();
        let dir = root.join("草稿");
        let error = write_draft(&dir, &json!({"duration":1}), &Interrupted).unwrap_err();
        assert_eq!(error.code, "io_error");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn concurrent_exports_keep_complete_documents_and_match_the_final_directory_name() {
        use std::sync::Barrier;
        let root = std::env::temp_dir().join(new_id());
        let project = Project::new("异地协作", "16:9", "25");
        let first = root.join(draft_name(
            &project.name,
            &project.active_episode().unwrap().title,
        ));
        fs::create_dir_all(&first).unwrap();
        fs::write(first.join("draft_content.json"), b"manual changes").unwrap();
        let barrier = Barrier::new(6);
        std::thread::scope(|scope| {
            for _ in 0..6 {
                scope.spawn(|| {
                    barrier.wait();
                    let result = export_jianying_draft(&project, &root).unwrap();
                    let dir = Path::new(&result.draft_dir);
                    let read = |name| {
                        serde_json::from_slice::<Value>(&fs::read(dir.join(name)).unwrap()).unwrap()
                    };
                    let content = read("draft_content.json");
                    let metadata = read("draft_meta_info.json");
                    assert_eq!(content["id"], metadata["draft_id"]);
                    assert_eq!(content["name"], metadata["draft_name"]);
                    assert_eq!(metadata["draft_fold_path"], result.draft_dir);
                    assert_eq!(content["name"], dir.file_name().unwrap().to_str().unwrap());
                    assert_eq!(fs::read_dir(dir).unwrap().count(), 2);
                });
            }
        });
        assert_eq!(fs::read_dir(&root).unwrap().count(), 7);
        assert_eq!(
            fs::read(first.join("draft_content.json")).unwrap(),
            b"manual changes"
        );
        assert_eq!(fs::read_dir(first).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn generates_valid_jianying_draft_json() {
        let mut proj = Project::new("测试短剧", "9:16", "25/1");
        let asset = Asset {
            id: "a1".into(),
            source_path: "/tmp/shot1_v2.mp4".into(),
            file_name: "shot1_v2.mp4".into(),
            kind: AssetKind::Video,
            duration_us: 4_000_000,
            width: Some(1080),
            height: Some(1920),
            has_audio: true,
            thumbnail_path: None,
            origin: None,
        };
        proj.assets.push(asset);
        let shot = &mut proj.episodes[0].scenes[0].shots[0];
        shot.dialogue_text = "今夜注定不平静。".into();
        shot.picture_takes.push(Take {
            id: "t1".into(),
            asset_id: "a1".into(),
            label: "v1".into(),
            trim_in_us: 500_000,
            trim_out_us: 3_500_000,
            volume: 0.8,
            muted: false,
            rating: TakeRating::Starred,
            note: String::new(),
            created_at: "2026-12-17T00:00:00Z".into(),
            origin: None,
        });
        shot.active_picture_id = Some("t1".into());

        let tmp = std::env::temp_dir().join(format!("vedia-jy-test-{}", new_id()));
        let res = export_jianying_draft(&proj, &tmp).unwrap();
        assert_eq!(res.video_segments, 1);
        assert_eq!(res.subtitle_segments, 1);
        assert_eq!(res.total_duration_us, 3_000_000);
        let draft_json: Value = serde_json::from_str(
            &fs::read_to_string(Path::new(&res.draft_dir).join("draft_content.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(draft_json["duration"], 3_000_000);
        let again = export_jianying_draft(&proj, &tmp).unwrap();
        assert_ne!(again.draft_dir, res.draft_dir);
        let _ = fs::remove_dir_all(&tmp);
    }
}
