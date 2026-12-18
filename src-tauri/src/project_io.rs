use crate::error::VediaError;
use crate::model::{Project, Scene, Shot};
use crate::timeutil::{new_id, now_iso};
use std::fs;
use std::path::Path;

pub fn save_project_file(path: &Path, project: &mut Project) -> Result<(), VediaError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| VediaError::io("创建项目目录", e))?;
    }
    project.updated_at = now_iso();
    let json = serde_json::to_string_pretty(project)
        .map_err(|e| VediaError::new("serialize_error", format!("序列化项目失败：{e}")))?;
    let tmp = path.with_extension("vedia.tmp");
    fs::write(&tmp, json).map_err(|e| VediaError::io("写入项目临时文件", e))?;
    fs::rename(&tmp, path).map_err(|e| VediaError::io("保存项目文件", e))?;
    Ok(())
}

pub fn load_project_file(path: &Path) -> Result<Project, VediaError> {
    let text = fs::read_to_string(path).map_err(|e| VediaError::io("读取项目文件", e))?;
    let project: Project = serde_json::from_str(&text)
        .map_err(|e| VediaError::new("invalid_project", format!("项目文件格式错误：{e}")))?;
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
        });
    };

    for (idx, line) in raw.lines().enumerate() {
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

        let cols: Vec<String> = if trimmed.starts_with('|') && trimmed.ends_with('|') {
            trimmed
                .trim_matches('|')
                .split('|')
                .map(|c| c.trim().to_string())
                .collect()
        } else if trimmed.contains('\t') {
            trimmed.split('\t').map(|c| c.trim().to_string()).collect()
        } else if trimmed.contains(',') || trimmed.contains('，') {
            trimmed
                .split(|c| c == ',' || c == '，')
                .map(|c| c.trim().to_string())
                .collect()
        } else {
            vec![trimmed.to_string()]
        };

        // Skip obvious header row on first line
        if idx == 0
            && cols.iter().any(|c| {
                c.contains("镜头") && (c.contains("画面") || c.contains("台词") || c.contains("场"))
            })
        {
            continue;
        }

        match cols.len() {
            1 => {
                push_shot(&mut scenes, &current_scene_title, None, String::new(), cols[0].clone());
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
                    cols[3].clone(),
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
