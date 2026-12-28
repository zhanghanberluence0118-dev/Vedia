//! Delivery presets for short-drama MP4 export. Applied at encode time only.
use crate::error::VediaError;
use crate::model::Project;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct ExportPreset {
    pub id: String,
    pub label: String,
    pub platforms: String,
    pub aspect: String,
    pub width: u32,
    pub height: u32,
    pub fps: String,
    pub video_bitrate_kbps: u32,
    pub audio_bitrate_kbps: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportEstimate {
    pub preset_id: String,
    pub duration_us: i64,
    pub video_bitrate_kbps: u32,
    pub audio_bitrate_kbps: u32,
    pub estimated_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub fps: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MissingMedia {
    pub asset_id: String,
    pub file_name: String,
    pub source_path: String,
    pub reason: String,
}

pub fn builtin_presets() -> Vec<ExportPreset> {
    vec![
        ExportPreset {
            id: "vertical_1080".into(),
            label: "抖音 / 小红书 / 快手".into(),
            platforms: "竖屏短剧交付".into(),
            aspect: "9:16".into(),
            width: 1080,
            height: 1920,
            fps: "30/1".into(),
            video_bitrate_kbps: 8000,
            audio_bitrate_kbps: 192,
        },
        ExportPreset {
            id: "landscape_1080".into(),
            label: "B站 / YouTube".into(),
            platforms: "横屏 1080p".into(),
            aspect: "16:9".into(),
            width: 1920,
            height: 1080,
            fps: "30/1".into(),
            video_bitrate_kbps: 8000,
            audio_bitrate_kbps: 192,
        },
        ExportPreset {
            id: "review_720".into(),
            label: "轻量审片".into(),
            platforms: "720p 审片样片".into(),
            aspect: "source".into(),
            width: 1280,
            height: 720,
            fps: "30/1".into(),
            video_bitrate_kbps: 2500,
            audio_bitrate_kbps: 128,
        },
    ]
}

pub fn preset_by_id(id: &str) -> Option<ExportPreset> {
    builtin_presets().into_iter().find(|p| p.id == id)
}

pub fn resolve_preset(project: &Project, preset_id: Option<&str>) -> Result<ExportPreset, VediaError> {
    let id = preset_id
        .filter(|s| !s.is_empty())
        .or(project.settings.export_preset.as_deref())
        .unwrap_or("vertical_1080");
    let mut preset = preset_by_id(id).ok_or_else(|| {
        VediaError::new("unknown_preset", format!("未知导出预设：{id}"))
    })?;
    if preset.id == "review_720" {
        apply_review_frame(&mut preset, &project.settings.aspect);
        if !project.settings.fps.is_empty() {
            preset.fps = project.settings.fps.clone();
        }
    }
    Ok(preset)
}

fn apply_review_frame(preset: &mut ExportPreset, aspect: &str) {
    match aspect {
        "16:9" => {
            preset.width = 1280;
            preset.height = 720;
            preset.aspect = "16:9".into();
        }
        "1:1" => {
            preset.width = 720;
            preset.height = 720;
            preset.aspect = "1:1".into();
        }
        _ => {
            preset.width = 720;
            preset.height = 1280;
            preset.aspect = "9:16".into();
        }
    }
}

pub fn apply_preset(project: &Project, preset: &ExportPreset) -> Project {
    let mut next = project.clone();
    next.settings.width = preset.width;
    next.settings.height = preset.height;
    next.settings.aspect = if preset.aspect == "source" {
        project.settings.aspect.clone()
    } else {
        preset.aspect.clone()
    };
    next.settings.fps = preset.fps.clone();
    next.settings.export_preset = Some(preset.id.clone());
    next
}

pub fn estimate_export(project: &Project, preset_id: Option<&str>) -> Result<ExportEstimate, VediaError> {
    let preset = resolve_preset(project, preset_id)?;
    let duration_us = project
        .assemble_active_episode()
        .iter()
        .map(|s| s.duration_us)
        .sum::<i64>()
        .max(0);
    let bits = (preset.video_bitrate_kbps + preset.audio_bitrate_kbps) as u64 * 1000;
    let estimated_bytes = bits.saturating_mul(duration_us as u64) / 8 / 1_000_000;
    Ok(ExportEstimate {
        preset_id: preset.id,
        duration_us,
        video_bitrate_kbps: preset.video_bitrate_kbps,
        audio_bitrate_kbps: preset.audio_bitrate_kbps,
        estimated_bytes,
        width: preset.width,
        height: preset.height,
        fps: preset.fps,
    })
}

/// Collect missing picture, voice and unmuted BGM files used by the active episode.
pub fn missing_export_media(project: &Project) -> Vec<MissingMedia> {
    let mut missing = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    let assembled = project.assemble_active_episode();
    for shot in &assembled {
        if let Some(take) = &shot.picture_take {
            push_missing(project, &take.asset_id, "画面", &mut missing, &mut seen);
        }
        if let Some(take) = &shot.voice_take {
            push_missing(project, &take.asset_id, "配音", &mut missing, &mut seen);
        }
    }
    if let Some(ep) = project.active_episode() {
        for bgm in ep.bgm_clips.iter().filter(|b| !b.muted) {
            push_missing(project, &bgm.asset_id, "配乐", &mut missing, &mut seen);
        }
    }
    missing
}

fn push_missing(
    project: &Project,
    asset_id: &str,
    kind: &str,
    missing: &mut Vec<MissingMedia>,
    seen: &mut std::collections::BTreeSet<String>,
) {
    if !seen.insert(asset_id.to_string()) {
        return;
    }
    match project.asset(asset_id) {
        Some(asset) if Path::new(&asset.source_path).is_file() => {}
        Some(asset) => missing.push(MissingMedia {
            asset_id: asset.id.clone(),
            file_name: asset.file_name.clone(),
            source_path: asset.source_path.clone(),
            reason: format!("{kind}文件缺失"),
        }),
        None => missing.push(MissingMedia {
            asset_id: asset_id.to_string(),
            file_name: String::new(),
            source_path: String::new(),
            reason: format!("{kind}引用无效"),
        }),
    }
}

pub fn ensure_export_media(project: &Project) -> Result<(), VediaError> {
    let missing = missing_export_media(project);
    if missing.is_empty() {
        return Ok(());
    }
    let detail = missing
        .iter()
        .map(|m| {
            if m.file_name.is_empty() {
                m.reason.clone()
            } else {
                format!("{} · {}", m.reason, m.file_name)
            }
        })
        .collect::<Vec<_>>()
        .join("；");
    Err(VediaError::new(
        "missing_file",
        format!("导出前发现缺失素材：{detail}"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Project;

    #[test]
    fn review_preset_follows_project_aspect() {
        let project = Project::new("竖屏", "9:16", "25/1");
        let preset = resolve_preset(&project, Some("review_720")).unwrap();
        assert_eq!((preset.width, preset.height), (720, 1280));
        assert_eq!(preset.fps, "25/1");
        let estimate = estimate_export(&project, Some("review_720")).unwrap();
        assert_eq!(estimate.duration_us, 3_000_000);
        assert!(estimate.estimated_bytes > 0);
    }

    #[test]
    fn unknown_preset_is_rejected() {
        let project = Project::new("测试", "16:9", "25/1");
        assert_eq!(
            resolve_preset(&project, Some("nope")).unwrap_err().code,
            "unknown_preset"
        );
    }
}
