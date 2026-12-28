use crate::error::VediaError;
use crate::model::{Project, Scene, Shot, SCHEMA_VERSION};
use crate::timeutil::{new_id, now_iso};
use std::fs;
use std::path::Path;

pub fn save_project_file(path: &Path, project: &mut Project) -> Result<(), VediaError> {
    crate::documents::protect_sources(project, path)?;
    project.updated_at = now_iso();
    let json = serde_json::to_string_pretty(project)
        .map_err(|e| VediaError::new("serialize_error", format!("序列化项目失败：{e}")))?;
    crate::documents::write_document(path, json.as_bytes())
}

pub fn load_project_file(path: &Path) -> Result<Project, VediaError> {
    let text = fs::read_to_string(path).map_err(|e| VediaError::io("读取项目文件", e))?;
    let project: Project = serde_json::from_str(&text)
        .map_err(|e| VediaError::new("invalid_project", format!("项目文件格式错误：{e}")))?;
    if project.schema_version != SCHEMA_VERSION {
        return Err(VediaError::new(
            "unsupported_schema",
            format!(
                "工程版本为 {}，当前支持版本 {}。请保留原文件并使用匹配的 Vedia 打开。",
                project.schema_version, SCHEMA_VERSION
            ),
        ));
    }
    if !project
        .episodes
        .iter()
        .any(|ep| ep.id == project.active_episode_id)
    {
        return Err(VediaError::new("invalid_episode", "工程没有有效的当前集。"));
    }
    Ok(project)
}

/// Parse pasted storyboard script text (TSV, CSV, Markdown table, or plain lines)
/// into a list of Scenes & Shots.
///
/// Supported formats:
/// - Markdown table: `| 场次 | 镜头 | 画面描述 | 台词 |`
/// - Tab/Comma separated: `第1场\t镜头1\t雨夜街头特写\t“你终于来了。”`
/// - Simple lines: each non-empty line creates a shot with dialogue text.
pub fn parse_script_into_scenes(raw: &str) -> Vec<Scene> {
    let mut scenes: Vec<Scene> = Vec::new();
    let mut current_scene_title = "第 1 场".to_string();

    let push_shot = |scenes: &mut Vec<Scene>,
                     scene_title: &str,
                     shot_title: Option<String>,
                     desc: String,
                     dialogue: String| {
        if scenes
            .last()
            .map(|s| s.title != scene_title)
            .unwrap_or(true)
        {
            let num = (scenes.len() + 1) as u32;
            scenes.push(Scene {
                id: new_id(),
                number: num,
                title: scene_title.to_string(),
                shots: Vec::new(),
            });
        }
        let scene = scenes.last_mut().unwrap();
        let shot_num = (scene.shots.len() + 1) as u32;
        let title = shot_title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("镜头 {shot_num}"));
        scene.shots.push(Shot {
            id: new_id(),
            number: shot_num,
            title,
            picture_description: desc.trim().to_string(),
            dialogue_text: dialogue.trim().to_string(),
            picture_takes: Vec::new(),
            active_picture_id: None,
            voice_takes: Vec::new(),
            active_voice_id: None,
            subtitle_enabled: !dialogue.trim().is_empty(),
            fallback_duration_us: 3_000_000,
            review_marks: Vec::new(),
        });
    };

    for line in raw.trim_start_matches('\u{feff}').lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Skip markdown table divider row like | --- | --- |
        if trimmed.starts_with('|')
            && trimmed
                .chars()
                .all(|c| c == '|' || c == '-' || c == ':' || c.is_whitespace())
        {
            continue;
        }
        // Heading starts a new scene
        if let Some(heading) = trimmed.strip_prefix('#') {
            let clean = heading.trim_start_matches('#').trim();
            if !clean.is_empty() {
                current_scene_title = clean.to_string();
            }
            continue;
        }

        let cols: Vec<String> =
            if trimmed.len() >= 2 && trimmed.starts_with('|') && trimmed.ends_with('|') {
                trimmed[1..trimmed.len() - 1]
                    .split('|')
                    .map(|s| s.trim().to_owned())
                    .collect()
            } else if line.contains('\t') {
                line.split('\t').map(|s| s.trim().to_owned()).collect()
            } else if trimmed.contains(',') {
                csv::ReaderBuilder::new()
                    .has_headers(false)
                    .trim(csv::Trim::All)
                    .from_reader(trimmed.as_bytes())
                    .records()
                    .next()
                    .and_then(Result::ok)
                    .map(|row| row.iter().map(str::to_owned).collect())
                    .unwrap_or_else(|| vec![trimmed.to_owned()])
            } else {
                vec![trimmed.to_string()]
            };

        if cols.iter().all(String::is_empty)
            || (cols.len() > 1
                && cols.iter().all(|c| {
                    matches!(
                        c.as_str(),
                        "场" | "场次"
                            | "场景"
                            | "镜头"
                            | "镜号"
                            | "画面"
                            | "画面描述"
                            | "台词"
                            | "对白"
                            | "旁白"
                    )
                }))
        {
            continue;
        }

        match cols.len() {
            1 => {
                push_shot(
                    &mut scenes,
                    &current_scene_title,
                    None,
                    String::new(),
                    cols[0].clone(),
                );
            }
            2 => {
                push_shot(
                    &mut scenes,
                    &current_scene_title,
                    None,
                    cols[0].clone(),
                    cols[1].clone(),
                );
            }
            3 => {
                push_shot(
                    &mut scenes,
                    &current_scene_title,
                    Some(cols[0].clone()),
                    cols[1].clone(),
                    cols[2].clone(),
                );
            }
            _ => {
                if !cols[0].is_empty() {
                    current_scene_title = cols[0].clone();
                }
                push_shot(
                    &mut scenes,
                    &current_scene_title,
                    Some(cols[1].clone()),
                    cols[2].clone(),
                    cols[3..].join(","),
                );
            }
        }
    }

    scenes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_newer_project_without_changing_it() {
        let file = std::env::temp_dir().join(format!("vedia-{}.json", new_id()));
        let mut p = Project::new("测试", "9:16", "25/1");
        p.schema_version += 1;
        let original = serde_json::to_string(&p).unwrap();
        fs::write(&file, &original).unwrap();
        assert_eq!(
            load_project_file(&file).unwrap_err().code,
            "unsupported_schema"
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn preserves_empty_cells_and_dialogue_punctuation() {
        let scenes = parse_script_into_scenes("\n场次\t镜头\t画面描述\t台词\n雨天\tA\t街道\t\n\tB\t门口\t等等，别走。\n雨天,C,室内,\"Wait, please\"\n好，我们走。");
        assert_eq!(scenes.len(), 1);
        let shots = &scenes[0].shots;
        assert_eq!(shots.len(), 4);
        assert!(!shots[0].subtitle_enabled);
        assert_eq!(shots[1].dialogue_text, "等等，别走。");
        assert_eq!(shots[2].dialogue_text, "Wait, please");
        assert_eq!(shots[3].dialogue_text, "好，我们走。");
    }

    #[test]
    fn loads_legacy_v2_without_optional_asset_fields() {
        let file = std::env::temp_dir().join(format!("vedia-legacy-{}.json", new_id()));
        let json = r#"{
          "schema_version": 2,
          "id": "p1",
          "name": "旧工程",
          "created_at": "2024-01-01T00:00:00Z",
          "updated_at": "2024-01-01T00:00:00Z",
          "settings": {"width":1080,"height":1920,"aspect":"9:16","fps":"25/1","audio_sample_rate":48000},
          "assets": [{
            "id": "a1",
            "source_path": "/tmp/S01_01.mp4",
            "file_name": "S01_01.mp4",
            "kind": "video",
            "duration_us": 3000000,
            "width": 1080,
            "height": 1920,
            "has_audio": true,
            "thumbnail_path": "/tmp/cache/a1.jpg"
          }],
          "episodes": [{
            "id": "e1",
            "number": 1,
            "title": "第 1 集",
            "scenes": [{
              "id": "s1",
              "number": 1,
              "title": "第 1 场",
              "shots": [{
                "id": "sh1",
                "number": 1,
                "title": "镜头 1",
                "picture_description": "",
                "dialogue_text": "旧字幕",
                "picture_takes": [],
                "active_picture_id": null,
                "voice_takes": [],
                "active_voice_id": null
              }]
            }],
            "bgm_clips": []
          }],
          "active_episode_id": "e1"
        }"#;
        fs::write(&file, json).unwrap();
        let project = load_project_file(&file).unwrap();
        assert_eq!(project.schema_version, 2);
        assert_eq!(project.assets[0].file_name, "S01_01.mp4");
        assert!(project.assets[0].fps.is_none());
        assert_eq!(project.episodes[0].scenes[0].shots[0].dialogue_text, "旧字幕");
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn saved_project_does_not_embed_thumbnail_blobs() {
        let file = std::env::temp_dir().join(format!("vedia-save-{}.json", new_id()));
        let mut project = Project::new("缓存", "9:16", "25/1");
        project.assets.push(crate::model::Asset {
            id: "a1".into(),
            source_path: "/tmp/clip.mp4".into(),
            file_name: "clip.mp4".into(),
            kind: crate::model::AssetKind::Video,
            duration_us: 1_000_000,
            width: Some(320),
            height: Some(180),
            has_audio: false,
            thumbnail_path: Some("data:image/jpeg;base64,aaaa".into()),
            fps: Some("25/1".into()),
        });
        crate::relink::sanitize_project_for_save(&mut project);
        save_project_file(&file, &mut project).unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(!text.contains("data:image"));
        assert!(!text.contains("thumbnail_data"));
        assert!(!text.contains("probe_cache"));
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn parse_markdown_storyboard() {
        let input = "\
| 场次 | 镜头 | 画面描述 | 台词 |
| --- | --- | --- | --- |
| 第1场 雨夜 | 镜头1 | 霓虹闪烁的街道远景 | 今夜注定不平静。 |
| 第1场 雨夜 | 镜头2 | 主角推开咖啡馆门 | 你迟到了三分钟。 |
| 第2场 室内 | 镜头1 | 桌上放着牛皮纸袋 | 东西我带来了。 |
";
        let scenes = parse_script_into_scenes(input);
        assert_eq!(scenes.len(), 2);
        assert_eq!(scenes[0].shots.len(), 2);
        assert_eq!(scenes[1].shots.len(), 1);
        assert_eq!(scenes[0].shots[1].dialogue_text, "你迟到了三分钟。");
    }
}
