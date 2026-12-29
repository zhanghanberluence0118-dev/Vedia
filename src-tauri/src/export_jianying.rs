use crate::error::VediaError;
use crate::media::interchange;
use crate::model::{AssetKind, Project};
use crate::timeutil::{new_id, parse_fps};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct JianyingExportResult {
    pub draft_dir: String,
    pub video_segments: usize,
    pub audio_segments: usize,
    pub subtitle_segments: usize,
    pub total_duration_us: i64,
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
    let assembled = interchange::timeline(project, ep)?;
    if assembled.is_empty() {
        return Err(empty());
    }
    let (fps_n, fps_d) = parse_fps(&project.settings.fps);
    let fps_f = (fps_n as f64) / (fps_d as f64);
    let total_duration_us: i64 = assembled.iter().map(|s| s.duration_us).sum();

    let mut videos_mat: Vec<Value> = Vec::new();
    let mut audios_mat: Vec<Value> = Vec::new();
    let mut texts_mat: Vec<Value> = Vec::new();
    let mut audio_fades: Vec<Value> = Vec::new();

    let mut video_segments: Vec<Value> = Vec::new();
    let mut voice_segments: Vec<Value> = Vec::new();
    let mut bgm_segments: Vec<Value> = Vec::new();
    let mut text_segments: Vec<Value> = Vec::new();

    for shot in &assembled {
        if let (Some(take), Some(asset)) = (&shot.picture_take, &shot.picture_asset) {
            let mat_id = new_id().to_uppercase();
            let seg_id = new_id().to_uppercase();
            let mat_type = if asset.kind == AssetKind::Image {
                "photo"
            } else {
                "video"
            };
            videos_mat.push(json!({
                "id": mat_id,
                "type": mat_type,
                "path": asset.source_path,
                "material_name": asset.file_name,
                "duration": asset.duration_us,
                "width": asset.width.unwrap_or(project.settings.width),
                "height": asset.height.unwrap_or(project.settings.height),
                "has_audio": asset.has_audio,
            }));

            video_segments.push(json!({
                "id": seg_id,
                "material_id": mat_id,
                "source_timerange": {
                    "start": take.trim_in_us,
                    "duration": shot.duration_us
                },
                "target_timerange": {
                    "start": shot.timeline_start_us,
                    "duration": shot.duration_us
                },
                "volume": if take.muted { 0.0 } else { take.volume },
                "speed": 1.0,
                "visible": true,
                "clip": {
                    "alpha": 1.0,
                    "flip": { "horizontal": false, "vertical": false },
                    "rotation": 0.0,
                    "scale": { "x": 1.0, "y": 1.0 },
                    "transform": { "x": 0.0, "y": 0.0 }
                }
            }));
        }

        if let (Some(vtake), Some(vasset)) = (&shot.voice_take, &shot.voice_asset) {
            let mat_id = new_id().to_uppercase();
            let seg_id = new_id().to_uppercase();
            // Splitting a shot can leave a short voice tail. The minimum
            // shot length doesn't extend the chosen audio past its out-point.
            let vdur = (vtake.trim_out_us - vtake.trim_in_us).min(shot.duration_us);
            audios_mat.push(json!({
                "id": mat_id,
                "type": "extract_music",
                "path": vasset.source_path,
                "name": vasset.file_name,
                "duration": vasset.duration_us,
            }));
            voice_segments.push(json!({
                "id": seg_id,
                "material_id": mat_id,
                "source_timerange": {
                    "start": vtake.trim_in_us,
                    "duration": vdur
                },
                "target_timerange": {
                    "start": shot.timeline_start_us,
                    "duration": vdur
                },
                "volume": if vtake.muted { 0.0 } else { vtake.volume },
                "speed": 1.0,
                "visible": true
            }));
        }

        if shot.subtitle_enabled && !shot.dialogue_text.trim().is_empty() {
            let mat_id = new_id().to_uppercase();
            let seg_id = new_id().to_uppercase();
            let text = shot.dialogue_text.trim();
            let rich_content = json!({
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
            })
            .to_string();

            texts_mat.push(json!({
                "id": mat_id,
                "type": "subtitle",
                "content": rich_content,
                "font_size": 8.0,
                "alignment": 1
            }));
            text_segments.push(json!({
                "id": seg_id,
                "material_id": mat_id,
                "target_timerange": {
                    "start": shot.timeline_start_us,
                    "duration": shot.duration_us
                },
                "visible": true,
                "clip": {
                    "alpha": 1.0,
                    "scale": { "x": 1.0, "y": 1.0 },
                    "transform": { "x": 0.0, "y": -0.78 }
                }
            }));
        }
    }

    for bgm in &ep.bgm_clips {
        if bgm.muted {
            continue;
        }
        if let Some(asset) = project.asset(&bgm.asset_id) {
            let mat_id = new_id().to_uppercase();
            let seg_id = new_id().to_uppercase();
            let dur = bgm.duration_us(total_duration_us);
            if dur <= 0 {
                continue;
            }
            audios_mat.push(json!({
                "id": mat_id,
                "type": "music",
                "path": asset.source_path,
                "name": asset.file_name,
                "duration": asset.duration_us,
            }));
            let mut extra_material_refs = Vec::new();
            let (head, tail) = bgm.fades(dur);
            if head > 0 || tail > 0 {
                let fade_id = new_id().to_uppercase();
                audio_fades.push(json!({
                    "id": fade_id,
                    "type": "audio_fade",
                    "fade_type": 0,
                    "fade_in_duration": head,
                    "fade_out_duration": tail
                }));
                extra_material_refs.push(fade_id);
            }
            bgm_segments.push(json!({
                "extra_material_refs": extra_material_refs,
                "id": seg_id,
                "material_id": mat_id,
                "source_timerange": {
                    "start": bgm.trim_in_us,
                    "duration": dur
                },
                "target_timerange": {
                    "start": bgm.timeline_start_us,
                    "duration": dur
                },
                "volume": bgm.volume,
                "speed": 1.0,
                "visible": true
            }));
        }
    }

    let mut tracks = vec![json!({
        "id": new_id().to_uppercase(),
        "type": "video",
        "attribute": 0,
        "flag": 0,
        "segments": video_segments
    })];
    if !voice_segments.is_empty() {
        tracks.push(json!({
            "id": new_id().to_uppercase(),
            "type": "audio",
            "attribute": 0,
            "flag": 0,
            "segments": voice_segments
        }));
    }
    // Overlapping music cues need independent tracks.
    for segment in bgm_segments {
        tracks.push(json!({
            "id": new_id().to_uppercase(),
            "type": "audio",
            "attribute": 0,
            "flag": 0,
            "segments": [segment]
        }));
    }
    if !text_segments.is_empty() {
        tracks.push(json!({
            "id": new_id().to_uppercase(),
            "type": "text",
            "attribute": 0,
            "flag": 0,
            "segments": text_segments
        }));
    }

    let (draft_name, draft_dir) = reserve_draft(parent_dir, &project.name, &ep.title)?;
    let draft_id = new_id().to_uppercase();
    let draft_content = json!({
        "id": draft_id,
        "version": 360000,
        "new_version": "110.0.0",
        "name": draft_name,
        "fps": fps_f,
        "duration": total_duration_us,
        "canvas_config": {
            "width": project.settings.width,
            "height": project.settings.height,
            "ratio": project.settings.aspect
        },
        "materials": {
            "videos": videos_mat,
            "audios": audios_mat,
            "audio_fades": audio_fades,
            "texts": texts_mat
        },
        "tracks": tracks
    });

    let now_us = chrono::Utc::now().timestamp_micros();
    let draft_meta = json!({
        "draft_id": draft_id,
        "draft_name": draft_name,
        "draft_fold_path": draft_dir.to_string_lossy(),
        "draft_root_path": parent_dir.to_string_lossy(),
        "tm_draft_create": now_us,
        "tm_draft_modified": now_us,
        "tm_duration": total_duration_us,
        "draft_removable_storage_device": ""
    });

    write_draft(&draft_dir, &draft_content, &draft_meta)?;

    Ok(JianyingExportResult {
        draft_dir: draft_dir.to_string_lossy().into_owned(),
        video_segments: videos_mat.len(),
        audio_segments: audios_mat.len(),
        subtitle_segments: texts_mat.len(),
        total_duration_us,
    })
}

fn reserve_draft(
    parent_dir: &Path,
    title: &str,
    episode: &str,
) -> Result<(String, PathBuf), VediaError> {
    let mut title = sanitize_name(title);
    let mut episode = sanitize_name(episode);
    // Leave room for the separator and numeric suffix on filesystems
    // with 255-byte names. Retain both names without splitting UTF-8.
    const BUDGET: usize = 230;
    episode.truncate(episode.floor_char_boundary(BUDGET - title.len().min(BUDGET / 2)));
    title.truncate(title.floor_char_boundary(BUDGET - episode.len()));
    let draft_name = format!("{title}_{episode}");
    fs::create_dir_all(parent_dir).map_err(|e| VediaError::io("创建草稿父目录", e))?;
    // A previous draft may already contain manual edits from Jianying.
    let mut suffix = 1;
    loop {
        let name = if suffix == 1 {
            draft_name.clone()
        } else {
            format!("{draft_name}_{suffix}")
        };
        let dir = parent_dir.join(&name);
        match fs::create_dir(&dir) {
            Ok(()) => return Ok((name, dir)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => suffix += 1,
            Err(e) => return Err(VediaError::io("创建剪映草稿目录", e)),
        }
    }
}

// Existing drafts are never opened for writing. Publish metadata last,
// after the complete timeline has reached disk. Roll back only the files
// this attempt actually created, never recurse into the user's directory.
fn write_draft(dir: &Path, content: &Value, metadata: &Value) -> Result<(), VediaError> {
    let mut created = Vec::new();
    let result = (|| -> io::Result<()> {
        for (name, document) in [
            ("draft_content.json", content),
            ("draft_meta_info.json", metadata),
        ] {
            let path = dir.join(name);
            let file = fs::File::create_new(&path)?;
            created.push(path);
            let mut writer = BufWriter::new(file);
            serde_json::to_writer_pretty(&mut writer, document)?;
            writer.flush()?;
            writer.get_ref().sync_all()?;
        }
        Ok(())
    })();
    result.map_err(|_| {
        for path in created {
            let _ = fs::remove_file(path);
        }
        let _ = fs::remove_dir(dir);
        VediaError::new(
            "io_error",
            "未能保存完整的剪映草稿。请检查可用空间和文件夹权限，再试一次。",
        )
    })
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
        let (_, dir) = reserve_draft(&root, "剪辑", "同名").unwrap();
        let occupied = dir.join("draft_meta_info.json");
        fs::write(&occupied, b"another writer").unwrap();
        let error = write_draft(&dir, &json!({"duration":1}), &json!({})).unwrap_err();
        assert_eq!(error.code, "io_error");
        assert_eq!(fs::read(occupied).unwrap(), b"another writer");
        assert!(!dir.join("draft_content.json").exists());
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
