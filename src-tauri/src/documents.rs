//! Text deliverables share the same assembled timeline as the video renderer.
use crate::error::VediaError;
use crate::model::{AssembledShot, Project};
use crate::timeutil::{new_id, srt_timestamp};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

pub fn protect_sources(project: &Project, path: &Path) -> Result<(), VediaError> {
    if path.canonicalize().is_ok_and(|dest| {
        project.assets.iter().any(|a| {
            Path::new(&a.source_path)
                .canonicalize()
                .is_ok_and(|src| src == dest)
        })
    }) {
        return Err(VediaError::new(
            "source_conflict",
            "写入位置与原素材相同，请更换文件名。",
        ));
    }
    Ok(())
}

pub fn write_document(path: &Path, data: &[u8]) -> Result<(), VediaError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| VediaError::io("创建目录", e))?;
    }
    let tmp = path.with_file_name(format!(".vedia-{}.tmp", new_id()));
    let mut file = fs::File::create_new(&tmp).map_err(|e| VediaError::io("创建临时文件", e))?;
    let result = file.write_all(data).and_then(|_| file.sync_all());
    drop(file);
    if let Err(err) = result.and_then(|_| fs::rename(&tmp, path)) {
        let _ = fs::remove_file(&tmp);
        return Err(VediaError::io("保存文件", err));
    }
    Ok(())
}

fn subtitles(shots: &[AssembledShot]) -> String {
    let mut text = String::new();
    for (idx, shot) in shots
        .iter()
        .filter(|s| s.subtitle_enabled && !s.dialogue_text.trim().is_empty())
        .enumerate()
    {
        // Blank lines delimit SRT cues. Preserve visible line breaks inside a cue.
        let dialogue = shot
            .dialogue_text
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        text.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            idx + 1,
            srt_timestamp(shot.timeline_start_us),
            srt_timestamp(shot.timeline_start_us + shot.duration_us),
            dialogue
        ));
    }
    text
}

/// A user may have edited the matching .srt outside Vedia. Only the movie path
/// was confirmed in the save dialog, so never replace an existing sidecar.
pub fn sidecar(movie: &Path, shots: &[AssembledShot]) -> Result<Option<String>, VediaError> {
    let data = subtitles(shots);
    if data.is_empty() {
        return Ok(None);
    }
    let stem = movie.file_stem().unwrap_or_default().to_string_lossy();
    for i in 0..10000 {
        let path = if i == 0 {
            movie.with_extension("srt")
        } else {
            movie.with_file_name(format!("{stem} ({i}).srt"))
        };
        match fs::File::create_new(&path) {
            Ok(mut file) => {
                if let Err(e) = file
                    .write_all(data.as_bytes())
                    .and_then(|_| file.sync_all())
                {
                    drop(file);
                    let _ = fs::remove_file(&path);
                    return Err(VediaError::io("视频已导出，写入字幕", e));
                }
                return Ok(Some(path.to_string_lossy().into_owned()));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(VediaError::io("视频已导出，创建字幕文件", e)),
        }
    }
    Err(VediaError::new(
        "subtitle_exists",
        "视频已导出，字幕文件重名过多，请单独导出字幕。",
    ))
}

fn csv_cell(input: &str) -> String {
    let value = input.trim();
    if value.starts_with(['=', '+', '-', '@']) {
        format!("'{value}")
    } else {
        value.into()
    }
}

fn shot_list(project: &Project, shots: &[AssembledShot]) -> Result<Vec<u8>, VediaError> {
    let mut writer = csv::Writer::from_writer(vec![0xef, 0xbb, 0xbf]);
    let err = |e: csv::Error| VediaError::new("csv_error", e.to_string());
    writer
        .write_record([
            "场次",
            "镜头",
            "入点",
            "出点",
            "画面描述",
            "台词",
            "字幕",
            "选用画面",
            "画面备注",
            "选用配音",
            "配音备注",
        ])
        .map_err(err)?;
    let ep = project
        .active_episode()
        .ok_or_else(|| VediaError::new("invalid_episode", "未找到本集"))?;
    for (item, (scene, shot)) in shots.iter().zip(
        ep.scenes
            .iter()
            .flat_map(|s| s.shots.iter().map(move |shot| (s, shot))),
    ) {
        let file = |a: &Option<crate::model::Asset>| {
            a.as_ref()
                .map(|a| csv_cell(&a.file_name))
                .unwrap_or_default()
        };
        let note = |t: &Option<crate::model::Take>| {
            t.as_ref().map(|t| csv_cell(&t.note)).unwrap_or_default()
        };
        writer
            .write_record([
                csv_cell(&scene.title),
                csv_cell(&shot.title),
                srt_timestamp(item.timeline_start_us),
                srt_timestamp(item.timeline_start_us + item.duration_us),
                csv_cell(&shot.picture_description),
                csv_cell(&shot.dialogue_text),
                if shot.subtitle_enabled { "开" } else { "关" }.to_owned(),
                file(&item.picture_asset),
                note(&item.picture_take),
                file(&item.voice_asset),
                note(&item.voice_take),
            ])
            .map_err(err)?;
    }
    writer
        .into_inner()
        .map_err(|e| VediaError::new("csv_error", e.to_string()))
}

// Keep positions consistent with locateMark in src/lib/director.ts. If a
// source has changed, label the suggested time explicitly in the handoff.
fn retake_list(project: &Project, shots: &[AssembledShot]) -> Result<Vec<u8>, VediaError> {
    let ep = project
        .active_episode()
        .ok_or_else(|| VediaError::new("invalid_episode", "未找到本集"))?;
    let mut writer = csv::Writer::from_writer(vec![0xef, 0xbb, 0xbf]);
    let err = |e: csv::Error| VediaError::new("csv_error", e.to_string());
    writer
        .write_record([
            "集",
            "场次",
            "镜头",
            "本集参考时间",
            "复核状态",
            "问题类型",
            "补镜要求",
            "当前画面",
            "当前配音",
            "画面描述",
            "台词",
        ])
        .map_err(err)?;
    let mut count = 0;
    for (item, (scene, shot)) in shots.iter().zip(
        ep.scenes
            .iter()
            .flat_map(|sc| sc.shots.iter().map(move |shot| (sc, shot))),
    ) {
        let mut rows = Vec::new();
        for m in shot.review_marks.iter().filter(|m| m.redo && !m.resolved) {
            let picture = item.picture_take.as_ref();
            let voice = item.voice_take.as_ref();
            let same_pic = m.picture_id.as_ref() == picture.map(|t| &t.id);
            let same_voice = m.voice_id.as_ref() == voice.map(|t| &t.id);
            let voice_shift = m
                .voice_in_us
                .saturating_sub(voice.map_or(0, |t| t.trim_in_us));
            let shift = match picture {
                Some(take) if same_pic => m.picture_in_us.saturating_sub(take.trim_in_us),
                None if same_pic && same_voice => voice_shift,
                _ => 0,
            };
            let offset = m.offset_us.saturating_add(shift);
            let reason = if !(0..item.duration_us).contains(&offset) {
                "待复核 · 原位置已裁掉"
            } else if !same_pic {
                "待复核 · 画面已更换"
            } else if !same_voice {
                "待复核 · 配音已更换"
            } else if voice.is_some() && shift != voice_shift {
                "待复核 · 配音位置已变"
            } else {
                "待补镜"
            };
            let time = item.timeline_start_us + offset.clamp(0, item.duration_us - 1);
            rows.push((time, reason, m));
        }
        rows.sort_by_key(|row| row.0);
        for (time, reason, m) in rows {
            writer
                .write_record([
                    csv_cell(&ep.title),
                    csv_cell(&scene.title),
                    csv_cell(&shot.title),
                    srt_timestamp(time),
                    reason.to_owned(),
                    csv_cell(&m.category),
                    csv_cell(&m.text),
                    item.picture_asset
                        .as_ref()
                        .map(|a| csv_cell(&a.file_name))
                        .unwrap_or_default(),
                    item.voice_asset
                        .as_ref()
                        .map(|a| csv_cell(&a.file_name))
                        .unwrap_or_default(),
                    csv_cell(&shot.picture_description),
                    csv_cell(&shot.dialogue_text),
                ])
                .map_err(err)?;
            count += 1;
        }
    }
    if count == 0 {
        return Err(VediaError::new("empty_retakes", "本集没有待补镜的批注。"));
    }
    writer
        .into_inner()
        .map_err(|e| VediaError::new("csv_error", e.to_string()))
}

fn marker_status_label(status: &str) -> &'static str {
    if status == "resolved" {
        "已解决"
    } else {
        "待改"
    }
}

fn review_items(project: &Project, shots: &[AssembledShot]) -> Vec<serde_json::Value> {
    let mut items = Vec::new();
    if let Some(ep) = project.active_episode() {
        for marker in &ep.markers {
            items.push(serde_json::json!({
                "kind": "marker",
                "id": marker.id,
                "time_us": marker.time_us,
                "timecode": crate::timeutil::srt_timestamp(marker.time_us).replace(',', "."),
                "status": marker.status,
                "status_label": marker_status_label(&marker.status),
                "text": marker.text,
            }));
        }
        for (item, shot) in shots.iter().zip(ep.scenes.iter().flat_map(|s| s.shots.iter())) {
            for mark in &shot.review_marks {
                let time = item.timeline_start_us + mark.offset_us.clamp(0, item.duration_us.saturating_sub(1));
                items.push(serde_json::json!({
                    "kind": "review",
                    "id": mark.id,
                    "time_us": time,
                    "timecode": crate::timeutil::srt_timestamp(time).replace(',', "."),
                    "status": if mark.resolved { "resolved" } else { "pending" },
                    "status_label": if mark.resolved { "已解决" } else { "待改" },
                    "category": mark.category,
                    "text": mark.text,
                    "shot": shot.title,
                }));
            }
        }
    }
    items.sort_by_key(|item| item.get("time_us").and_then(|v| v.as_i64()).unwrap_or(0));
    items
}

fn review_markdown(project: &Project, shots: &[AssembledShot]) -> Result<Vec<u8>, VediaError> {
    let ep = project
        .active_episode()
        .ok_or_else(|| VediaError::new("invalid_episode", "未找到本集"))?;
    let items = review_items(project, shots);
    if items.is_empty() {
        return Err(VediaError::new("empty_review", "本集没有审片意见。"));
    }
    let mut text = format!("# 审片意见 · {} · {}\n\n", project.name, ep.title);
    for item in items {
        let status = item["status_label"].as_str().unwrap_or("待改");
        let time = item["timecode"].as_str().unwrap_or("00:00:00.000");
        let body = item["text"].as_str().unwrap_or("").replace('\n', " ");
        text.push_str(&format!("- [{status}] `{time}` {body}\n"));
    }
    Ok(text.into_bytes())
}

fn review_json(project: &Project, shots: &[AssembledShot]) -> Result<Vec<u8>, VediaError> {
    let ep = project
        .active_episode()
        .ok_or_else(|| VediaError::new("invalid_episode", "未找到本集"))?;
    let items = review_items(project, shots);
    if items.is_empty() {
        return Err(VediaError::new("empty_review", "本集没有审片意见。"));
    }
    let payload = serde_json::json!({
        "schema_version": project.schema_version,
        "project": project.name,
        "episode": ep.title,
        "items": items,
    });
    serde_json::to_vec_pretty(&payload)
        .map_err(|e| VediaError::new("serialize_error", format!("序列化审片清单失败：{e}")))
}

pub fn export_document(project: &Project, path: &Path, kind: &str) -> Result<PathBuf, VediaError> {
    let extension = match kind {
        "retakes" => "csv",
        "review_md" => "md",
        "review_json" => "json",
        other => other,
    };
    if !matches!(kind, "csv" | "srt" | "retakes" | "review_md" | "review_json")
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(VediaError::new(
            "invalid_output",
            "请使用与导出类型一致的扩展名。",
        ));
    }
    protect_sources(project, path)?;
    let shots = project.assemble_active_episode();
    if shots.is_empty() {
        return Err(VediaError::new("empty_episode", "本集没有镜头。"));
    }
    let data = if kind == "retakes" {
        retake_list(project, &shots)?
    } else if kind == "csv" {
        shot_list(project, &shots)?
    } else if kind == "review_md" {
        review_markdown(project, &shots)?
    } else if kind == "review_json" {
        review_json(project, &shots)?
    } else {
        subtitles(&shots).into_bytes()
    };
    if data.is_empty() {
        return Err(VediaError::new(
            "no_subtitles",
            "本集没有启用字幕的非空台词。",
        ));
    }
    write_document(path, &data)?;
    Ok(path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Shot;

    #[test]
    fn sidecar_keeps_existing_edits_and_multiline_cues() {
        let mut p = Project::new("短剧", "9:16", "25/1");
        let shots = &mut p.episodes[0].scenes[0].shots;
        shots[0].dialogue_text = "第一句\r\n\r\n第二句".into();
        shots[0].subtitle_enabled = true;
        shots.push(Shot::new(2, "空镜"));
        shots[1].dialogue_text = "跳过".into();
        shots[1].subtitle_enabled = false;
        shots.push(Shot::new(3, "重逢"));
        shots[2].dialogue_text = "回来吧".into();
        shots[2].subtitle_enabled = true;
        let path = std::env::temp_dir().join(format!("vedia-{}.mp4", new_id()));
        let existing = path.with_extension("srt");
        fs::write(&existing, "人工校对版").unwrap();
        let generated = sidecar(&path, &p.assemble_active_episode())
            .unwrap()
            .unwrap();
        assert_eq!(fs::read_to_string(&existing).unwrap(), "人工校对版");
        let actual = fs::read_to_string(&generated).unwrap();
        assert!(actual.contains("第一句\n第二句\n\n2\n00:00:06,000"));
        assert!(!actual.contains("跳过"));
        let standalone = path.with_extension("standalone.srt");
        export_document(&p, &standalone, "srt").unwrap();
        assert_eq!(fs::read_to_string(&standalone).unwrap(), actual);
        for f in [existing, PathBuf::from(generated), standalone] {
            fs::remove_file(f).unwrap();
        }
    }

    #[test]
    fn csv_round_trips_dialogue_and_escapes_formulas() {
        let mut p = Project::new("短剧", "9:16", "25/1");
        let shot = &mut p.episodes[0].scenes[0].shots[0];
        shot.dialogue_text = "雨夜, \"重逢\"\n下一句".into();
        shot.title = "=1+1".into();
        let bytes = shot_list(&p, &p.assemble_active_episode()).unwrap();
        let mut reader = csv::Reader::from_reader(bytes.as_slice());
        let row = reader.records().next().unwrap().unwrap();
        assert_eq!(&row[1], "'=1+1");
        assert_eq!(&row[5], "雨夜, \"重逢\"\n下一句");
        assert_eq!(row.len(), 11);
    }

    #[test]
    fn empty_subtitles_do_not_replace_files() {
        let p = Project::new("短剧", "9:16", "25/1");
        let path = std::env::temp_dir().join(format!("vedia-{}.srt", new_id()));
        fs::write(&path, "保留").unwrap();
        assert_eq!(
            export_document(&p, &path, "srt").unwrap_err().code,
            "no_subtitles"
        );
        assert_eq!(
            export_document(&p, &path, "csv").unwrap_err().code,
            "invalid_output"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "保留");
        fs::remove_file(path).unwrap();
    }
}
