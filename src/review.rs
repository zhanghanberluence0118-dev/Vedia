//! One-episode checks before export. These are the gaps that waste time on an
//! AI short drama: a shot with no picture, a line with neither voice nor
//! subtitles, an unresolved duration, or a media file that is no longer there.

use crate::model::{safe_relative, Asset, AssetKind, Episode, Project, Shot, TrackKind};
use crate::timeline::shot_timing;
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Block,
    Warn,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReviewItem {
    pub severity: Severity,
    pub code: String,
    pub shot_id: Option<String>,
    pub asset_id: Option<String>,
    pub clip_id: Option<String>,
    pub at_us: Option<i64>,
    pub message: String,
}

pub fn episode_review(project: &Project, dir: &Path) -> Vec<ReviewItem> {
    let Ok(index) = project.active_index() else {
        return Vec::new();
    };
    let episode = &project.episodes[index];
    let mut blocks = Vec::new();
    let mut warns = Vec::new();
    let mut reported_assets = HashSet::new();
    let picture_ready = episode
        .track(TrackKind::Picture)
        .ok()
        .into_iter()
        .flat_map(|track| track.clips.iter())
        .any(|clip| clip.enabled && clip.generated.as_deref() != Some("black") && clip.asset_id.is_some());
    let any_shot = episode.scenes.iter().any(|scene| !scene.shots.is_empty());
    if !picture_ready && !any_shot {
        blocks.push(ReviewItem {
            severity: Severity::Block,
            code: "empty".into(),
            shot_id: None,
            asset_id: None,
            clip_id: None,
            at_us: Some(0),
            message: "这一集还没有镜头，也没有画面。".into(),
        });
    }

    for clip in episode.tracks.iter().flat_map(|track| &track.clips) {
        let Some(asset_id) = clip.asset_id.as_deref() else {
            continue;
        };
        if !reported_assets.insert(asset_id.to_string()) {
            continue;
        }
        if let Some(item) = missing_asset(
            project,
            dir,
            asset_id,
            clip.shot_id.clone(),
            Some(clip.id.clone()),
            Some(clip.timeline_start_us),
        ) {
            blocks.push(item);
        }
    }

    for scene in &episode.scenes {
        for shot in &scene.shots {
            for slot in [
                &shot.slots.picture,
                &shot.slots.voice,
                &shot.slots.original,
            ] {
                let Some(version) = slot.current() else {
                    continue;
                };
                if !reported_assets.insert(version.asset_id.clone()) {
                    continue;
                }
                if let Some(item) = missing_asset(
                    project,
                    dir,
                    &version.asset_id,
                    Some(shot.id.clone()),
                    picture_clip_id(episode, &shot.id),
                    shot_at(episode, &shot.id),
                ) {
                    blocks.push(item);
                }
            }
            if !has_picture(project, shot) {
                blocks.push(ReviewItem {
                    severity: Severity::Block,
                    code: "no_picture".into(),
                    shot_id: Some(shot.id.clone()),
                    asset_id: None,
                    clip_id: picture_clip_id(episode, &shot.id),
                    at_us: shot_at(episode, &shot.id),
                    message: format!("{} 没有画面。", shot.title),
                });
            } else if picture_file_missing(project, dir, shot) {
                // The missing file is already a blocking item.
            } else if !shot_on_timeline(episode, shot) {
                warns.push(ReviewItem {
                    severity: Severity::Warn,
                    code: "not_on_timeline".into(),
                    shot_id: Some(shot.id.clone()),
                    asset_id: None,
                    clip_id: None,
                    at_us: None,
                    message: format!("{} 的画面还没放到时间线上。", shot.title),
                });
            }
            if shot_timing(project, shot).status == crate::model::DurationStatus::NeedsConfirm {
                warns.push(ReviewItem {
                    severity: Severity::Warn,
                    code: "duration".into(),
                    shot_id: Some(shot.id.clone()),
                    asset_id: None,
                    clip_id: picture_clip_id(episode, &shot.id),
                    at_us: shot_at(episode, &shot.id),
                    message: format!("{} 的时长还没确认。", shot.title),
                });
            }
            if uncovered_line(episode, project, shot) {
                warns.push(ReviewItem {
                    severity: Severity::Warn,
                    code: "dialogue".into(),
                    shot_id: Some(shot.id.clone()),
                    asset_id: None,
                    clip_id: picture_clip_id(episode, &shot.id),
                    at_us: shot_at(episode, &shot.id),
                    message: format!("{} 有台词，还没有配音，也没有对应字幕。", shot.title),
                });
            }
        }
    }

    blocks.extend(warns);
    blocks
}

fn picture_file_missing(project: &Project, dir: &Path, shot: &Shot) -> bool {
    let Some(version) = shot.slots.picture.current() else {
        return false;
    };
    match project.assets.iter().find(|asset| asset.id == version.asset_id) {
        Some(asset) => !file_ready(dir, asset),
        None => true,
    }
}

fn missing_asset(
    project: &Project,
    dir: &Path,
    asset_id: &str,
    shot_id: Option<String>,
    clip_id: Option<String>,
    at_us: Option<i64>,
) -> Option<ReviewItem> {
    let Some(asset) = project.assets.iter().find(|asset| asset.id == asset_id) else {
        return Some(ReviewItem {
            severity: Severity::Block,
            code: "missing_media".into(),
            shot_id,
            asset_id: Some(asset_id.to_string()),
            clip_id,
            at_us,
            message: "有一段引用的素材已经不在素材库里。".into(),
        });
    };
    if file_ready(dir, asset) {
        None
    } else {
        Some(ReviewItem {
            severity: Severity::Block,
            code: "missing_media".into(),
            shot_id,
            asset_id: Some(asset.id.clone()),
            clip_id,
            at_us,
            message: format!("找不到素材「{}」。", asset.original_name),
        })
    }
}

fn file_ready(dir: &Path, asset: &Asset) -> bool {
    safe_relative(&asset.relative_path)
        .ok()
        .is_some_and(|rel| dir.join(rel).is_file())
}

fn has_picture(project: &Project, shot: &Shot) -> bool {
    let Some(version) = shot.slots.picture.current() else {
        return false;
    };
    project.asset(&version.asset_id).is_ok_and(|asset| {
        matches!(asset.kind, AssetKind::Video | AssetKind::Image) && file_ready_loose(asset)
    })
}

fn file_ready_loose(asset: &Asset) -> bool {
    // A picture version whose file is gone is reported as missing media, not as "no picture".
    safe_relative(&asset.relative_path).is_ok()
}

fn shot_on_timeline(episode: &Episode, shot: &Shot) -> bool {
    let Some(version) = shot.slots.picture.current() else {
        return false;
    };
    episode
        .track(TrackKind::Picture)
        .ok()
        .into_iter()
        .flat_map(|track| track.clips.iter())
        .any(|clip| {
            clip.enabled
                && clip.generated.as_deref() != Some("black")
                && (clip.shot_id.as_deref() == Some(shot.id.as_str())
                    || clip.version_id.as_deref() == Some(version.id.as_str()))
        })
}

fn has_voice(project: &Project, shot: &Shot) -> bool {
    let Some(version) = shot.slots.voice.current() else {
        return false;
    };
    let Ok(asset) = project.asset(&version.asset_id) else {
        return false;
    };
    match asset.kind {
        AssetKind::Audio => true,
        AssetKind::Video => asset.probe.as_ref().is_some_and(|probe| probe.has_audio),
        _ => false,
    }
}

fn uncovered_line(episode: &Episode, project: &Project, shot: &Shot) -> bool {
    let line = shot.dialogue_text.trim();
    if line.is_empty() || has_voice(project, shot) {
        return false;
    }
    !episode.subtitles.iter().any(|cue| {
        cue.shot_id.as_deref() == Some(shot.id.as_str()) || cue.text.trim() == line
    })
}

fn picture_clip_id(episode: &Episode, shot_id: &str) -> Option<String> {
    episode
        .track(TrackKind::Picture)
        .ok()?
        .clips
        .iter()
        .find(|clip| clip.shot_id.as_deref() == Some(shot_id))
        .map(|clip| clip.id.clone())
}

fn shot_at(episode: &Episode, shot_id: &str) -> Option<i64> {
    episode
        .tracks
        .iter()
        .flat_map(|track| track.clips.iter())
        .filter(|clip| clip.shot_id.as_deref() == Some(shot_id))
        .map(|clip| clip.timeline_start_us)
        .min()
}
