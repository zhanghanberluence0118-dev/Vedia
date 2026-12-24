//! Keep an assembled timeline in step with a shot, without wiping other shots.
//!
//! Switching the current picture or voice, shortening the longer side, or
//! confirming a duration mismatch updates that shot's clips when they still
//! match the last assembly. Manual splits, trims, and reorders stay. When a
//! manual edit on that shot cannot be kept, nothing is written until the
//! caller chooses apply or keep.

use crate::error::VediaError;
use crate::model::{Clip, Episode, Project, TrackKind};
use crate::timeline::{self, AssembledShot};
use crate::timeutil::format_secs;
use serde::Serialize;

const TOLERANCE_US: i64 = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimelinePolicy {
    /// Update the timeline when this shot's clips still match assembly.
    /// Otherwise report a choice and change nothing.
    Auto,
    /// Rewrite this shot's timeline block. Other shots keep their edits.
    Apply,
    /// Change the shot only. Leave every timeline clip where it is.
    Keep,
}

impl TimelinePolicy {
    pub fn parse(text: Option<&str>) -> Result<Self, VediaError> {
        match text.unwrap_or("auto") {
            "" | "auto" => Ok(Self::Auto),
            "apply" => Ok(Self::Apply),
            "keep" => Ok(Self::Keep),
            _ => Err(VediaError::new(
                "invalid_action",
                "时间线的处理只能是 auto（能保住就更新）、apply（按新版本重写这一镜）或 keep（只改镜头）。",
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TimelineChoice {
    pub summary: String,
    pub changes: Vec<String>,
    pub apply_label: String,
    pub keep_label: String,
}

#[derive(Debug)]
pub(crate) struct RetargetEffect {
    pub notice: String,
    pub pushed: Vec<String>,
}

#[derive(Debug)]
pub(crate) enum Plan {
    /// Shot change does not need to move clips.
    Idle { notice: String },
    /// Safe to rewrite this shot and ripple what follows.
    Apply,
    Ask(TimelineChoice),
}

pub(crate) fn shot_on_timeline(project: &Project, shot_id: &str) -> bool {
    episode_of(project, shot_id).is_some_and(|episode| {
        episode.tracks.iter().any(|track| {
            matches!(
                track.kind,
                TrackKind::Picture | TrackKind::Voice | TrackKind::Original
            ) && track.clips.iter().any(|clip| clip.shot_id.as_deref() == Some(shot_id))
        })
    })
}

/// `before` is the project before the shot change. `changed` is a clone after
/// the shot change and before any timeline edit.
pub(crate) fn plan(
    before: &Project,
    changed: &Project,
    shot_id: &str,
    apply_label: &str,
) -> Result<Plan, VediaError> {
    if !shot_on_timeline(before, shot_id) {
        return Ok(Plan::Idle {
            notice: "时间线上还没有这一镜。".into(),
        });
    }
    if matches_assembly(changed, shot_id)? {
        return Ok(Plan::Idle {
            notice: "时间线本来就和这一镜一致。".into(),
        });
    }
    let before_faithful = matches_assembly(before, shot_id)?;
    let mut trial = changed.clone();
    let effect = retarget(&mut trial, shot_id)?;
    if before_faithful && effect.pushed.is_empty() {
        return Ok(Plan::Apply);
    }
    Ok(Plan::Ask(describe(
        before,
        shot_id,
        &effect,
        before_faithful,
        apply_label,
    )))
}

pub(crate) fn matches_assembly(project: &Project, shot_id: &str) -> Result<bool, VediaError> {
    let Some(episode) = episode_of(project, shot_id) else {
        return Ok(false);
    };
    let shot = project.shot(shot_id)?;
    let picture = shot_clips(episode, TrackKind::Picture, shot_id);
    let voice = shot_clips(episode, TrackKind::Voice, shot_id);
    let original = shot_clips(episode, TrackKind::Original, shot_id);
    if picture.is_empty() && voice.is_empty() && original.is_empty() {
        return Ok(false);
    }
    if picture.len() != 1 {
        return Ok(false);
    }
    let start = picture[0].timeline_start_us;
    let expected = timeline::assemble_shot(project, shot, start)?;
    if !media_eq(&picture[0], &expected.picture) {
        return Ok(false);
    }
    Ok(audio_eq(&voice, expected.voice.as_ref(), start)
        && audio_eq(&original, expected.original.as_ref(), start))
}

pub(crate) fn retarget(project: &mut Project, shot_id: &str) -> Result<RetargetEffect, VediaError> {
    let episode_index = project.shot_location(shot_id)?.0;
    {
        let episode = &project.episodes[episode_index];
        for kind in [TrackKind::Picture, TrackKind::Voice, TrackKind::Original] {
            if episode.track(kind)?.locked {
                return Err(VediaError::new(
                    "locked",
                    "画面、配音或原声轨已锁定，时间线没有改。",
                ));
            }
        }
    }
    let shot = project.shot(shot_id)?.clone();
    let old_picture = {
        let episode = &project.episodes[episode_index];
        shot_clips(episode, TrackKind::Picture, shot_id)
    };
    let old_voice = {
        let episode = &project.episodes[episode_index];
        shot_clips(episode, TrackKind::Voice, shot_id)
    };
    let old_original = {
        let episode = &project.episodes[episode_index];
        shot_clips(episode, TrackKind::Original, shot_id)
    };
    let anchor = old_picture
        .iter()
        .chain(old_voice.iter())
        .chain(old_original.iter())
        .map(|clip| clip.timeline_start_us)
        .min()
        .unwrap_or(0);
    let old_end = old_picture
        .iter()
        .map(|clip| clip.timeline_start_us + clip.timeline_duration_us)
        .max()
        .unwrap_or_else(|| {
            old_voice
                .iter()
                .chain(old_original.iter())
                .map(|clip| clip.timeline_start_us + clip.timeline_duration_us)
                .max()
                .unwrap_or(anchor)
        });
    let duration_before = if old_picture.is_empty() {
        (old_end - anchor).max(0)
    } else {
        old_picture.iter().map(|clip| clip.timeline_duration_us).sum()
    };
    let old_anchors = picture_anchors(&project.episodes[episode_index]);
    let built = timeline::assemble_shot(project, &shot, anchor)?;
    let keep_picture = old_picture.len() == 1 && media_eq(&old_picture[0], &built.picture);

    let AssembledShot {
        picture,
        voice,
        original,
    } = built;
    let picture_id = if keep_picture {
        old_picture[0].id.clone()
    } else {
        let id = picture.id.clone();
        let episode = &mut project.episodes[episode_index];
        episode
            .track_mut(TrackKind::Picture)?
            .clips
            .retain(|clip| clip.shot_id.as_deref() != Some(shot_id));
        episode.track_mut(TrackKind::Picture)?.clips.push(picture);
        timeline::ripple_picture(episode);
        id
    };
    let picture_start = project.episodes[episode_index]
        .track(TrackKind::Picture)?
        .clips
        .iter()
        .find(|clip| clip.id == picture_id)
        .map(|clip| clip.timeline_start_us)
        .unwrap_or(anchor);
    let duration_after = project.episodes[episode_index]
        .track(TrackKind::Picture)?
        .clips
        .iter()
        .find(|clip| clip.id == picture_id)
        .map(|clip| clip.timeline_duration_us)
        .unwrap_or(0);
    let new_end = picture_start + duration_after;
    let delta = new_end - old_end;

    {
        let episode = &mut project.episodes[episode_index];
        for kind in [TrackKind::Voice, TrackKind::Original] {
            episode
                .track_mut(kind)?
                .clips
                .retain(|clip| clip.shot_id.as_deref() != Some(shot_id));
        }
        timeline::resync_linked(episode)?;
    }
    let new_anchors = picture_anchors(&project.episodes[episode_index]);
    {
        let episode = &mut project.episodes[episode_index];
        for kind in [
            TrackKind::Voice,
            TrackKind::Original,
            TrackKind::SoundEffect,
            TrackKind::Music,
        ] {
            for clip in &mut episode.track_mut(kind)?.clips {
                if clip.shot_id.as_deref() == Some(shot_id) || clip.sync_picture_clip_id.is_some() {
                    continue;
                }
                if let Some(other) = clip.shot_id.clone() {
                    if let (Some(old_at), Some(new_at)) =
                        (old_anchors.get(&other), new_anchors.get(&other))
                    {
                        clip.timeline_start_us += new_at - old_at;
                    }
                } else if clip.timeline_start_us + TOLERANCE_US >= old_end {
                    clip.timeline_start_us = (clip.timeline_start_us + delta).max(0);
                }
            }
        }
    }
    place_shot_audio(
        &mut project.episodes[episode_index],
        voice,
        original,
        picture_start,
        &picture_id,
    )?;
    let mut pushed = Vec::new();
    for kind in [
        TrackKind::Voice,
        TrackKind::Original,
        TrackKind::SoundEffect,
        TrackKind::Music,
    ] {
        let clips = &mut project.episodes[episode_index].track_mut(kind)?.clips;
        pushed.extend(push_overlaps(clips));
    }
    let notice = if (duration_after - duration_before).abs() > TOLERANCE_US {
        format!(
            "这一镜从 {} 秒变成 {} 秒，排在后面的片段跟着移动。其他镜头的剪辑还在。",
            format_secs(duration_before),
            format_secs(duration_after)
        )
    } else if keep_picture {
        "这一镜的声音已按当前版本重排，画面长度没变。其他镜头的剪辑还在。".into()
    } else {
        "这一镜的画面和声音已按当前版本重排。其他镜头的剪辑还在。".into()
    };
    let mut notice = notice;
    if !pushed.is_empty() {
        notice.push_str(" 为了不叠在一起，有手动放的声音被后移。");
    }
    Ok(RetargetEffect { notice, pushed })
}

fn place_shot_audio(
    episode: &mut Episode,
    voice: Option<Clip>,
    original: Option<Clip>,
    picture_start: i64,
    picture_id: &str,
) -> Result<(), VediaError> {
    if let Some(mut voice) = voice {
        voice.timeline_start_us = picture_start;
        let track = episode.track_mut(TrackKind::Voice)?;
        if !track.locked {
            track.clips.push(voice);
        }
    }
    if let Some(mut original) = original {
        original.timeline_start_us = picture_start;
        original.sync_picture_clip_id = Some(picture_id.to_string());
        let track = episode.track_mut(TrackKind::Original)?;
        if !track.locked {
            track.clips.push(original);
        }
    }
    Ok(())
}

fn preview_line(notice: &str) -> String {
    notice
        .replace("这一镜从 ", "这一镜会从 ")
        .replace("跟着移动", "会跟着移动")
        .replace("已按当前版本重排", "会按当前版本重排")
        .replace("被后移", "会被后移")
}

fn describe(
    before: &Project,
    shot_id: &str,
    effect: &RetargetEffect,
    before_faithful: bool,
    apply_label: &str,
) -> TimelineChoice {
    let title = before
        .shot(shot_id)
        .map(|shot| shot.title.clone())
        .unwrap_or_else(|_| "这一镜".into());
    let mut changes = Vec::new();
    if before_faithful {
        changes.push("这一镜本身还是装配时的样子。".into());
        changes.push(preview_line(&effect.notice));
    } else {
        changes.extend(manual_notes(before, shot_id));
        changes.push(
            "若更新时间线，只会重写这一镜的画面、配音和原声。这一镜自己的分割和修剪不会保留。"
                .into(),
        );
        changes.push("其他镜头的分割、修剪和顺序会保留，只随时长差前后移动。".into());
        changes.push("若只改镜头，时间线上仍是原来的素材，和镜头里的当前版本会不一样。".into());
        changes.push(preview_line(&effect.notice));
    }
    changes.extend(effect.pushed.iter().cloned());
    let summary = if before_faithful {
        format!("更新「{title}」会挪动时间线上手动放的声音，避免叠在一起。")
    } else {
        format!("「{title}」在时间线上有手动剪辑，不能悄悄改掉。")
    };
    TimelineChoice {
        summary,
        changes,
        apply_label: apply_label.to_string(),
        keep_label: "只改镜头，时间线不动".into(),
    }
}

fn manual_notes(project: &Project, shot_id: &str) -> Vec<String> {
    let Some(episode) = episode_of(project, shot_id) else {
        return Vec::new();
    };
    let picture = shot_clips(episode, TrackKind::Picture, shot_id);
    let voice = shot_clips(episode, TrackKind::Voice, shot_id);
    let original = shot_clips(episode, TrackKind::Original, shot_id);
    let mut notes = Vec::new();
    if picture.len() > 1 {
        notes.push(format!("这一镜的画面被分成了 {} 段。", picture.len()));
        let mut cursor = picture[0].timeline_start_us + picture[0].timeline_duration_us;
        let mut split_apart = false;
        for clip in picture.iter().skip(1) {
            if clip.timeline_start_us > cursor + TOLERANCE_US {
                split_apart = true;
            }
            cursor = clip.timeline_start_us + clip.timeline_duration_us;
        }
        if split_apart {
            notes.push("这几段画面中间夹了别的片段。".into());
        }
    } else if picture.is_empty() && (!voice.is_empty() || !original.is_empty()) {
        notes.push("时间线上已经没有这一镜的画面。".into());
    } else if picture.len() == 1 {
        if let Ok(false) = matches_assembly(project, shot_id) {
            notes.push("这一镜的入点、出点或时长已经手动改过。".into());
        }
    }
    if voice.len() > 1 {
        notes.push(format!("这一镜的配音被分成了 {} 段。", voice.len()));
    }
    if original.len() > 1 {
        notes.push(format!("这一镜的原声被分成了 {} 段。", original.len()));
    }
    if let Some(picture) = picture.first() {
        let slipped = voice.iter().chain(original.iter()).any(|clip| {
            (clip.timeline_start_us - picture.timeline_start_us).abs() > TOLERANCE_US
        });
        if slipped {
            notes.push("这一镜的声音没有贴在画面起点上。".into());
        }
    }
    if notes.is_empty() {
        notes.push("这一镜的时间线和按镜头装配的结果不一样。".into());
    }
    notes
}

fn episode_of<'a>(project: &'a Project, shot_id: &str) -> Option<&'a Episode> {
    let index = project.shot_location(shot_id).ok()?.0;
    project.episodes.get(index)
}

fn shot_clips(episode: &Episode, kind: TrackKind, shot_id: &str) -> Vec<Clip> {
    let mut clips: Vec<Clip> = episode
        .track(kind)
        .map(|track| {
            track
                .clips
                .iter()
                .filter(|clip| clip.shot_id.as_deref() == Some(shot_id))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    clips.sort_by_key(|clip| (clip.timeline_start_us, clip.id.clone()));
    clips
}

fn picture_anchors(episode: &Episode) -> std::collections::HashMap<String, i64> {
    let mut map = std::collections::HashMap::new();
    if let Ok(track) = episode.track(TrackKind::Picture) {
        for clip in &track.clips {
            if let Some(shot_id) = clip.shot_id.clone() {
                map.entry(shot_id)
                    .and_modify(|start: &mut i64| *start = (*start).min(clip.timeline_start_us))
                    .or_insert(clip.timeline_start_us);
            }
        }
    }
    map
}

fn media_eq(left: &Clip, right: &Clip) -> bool {
    left.asset_id == right.asset_id
        && left.version_id == right.version_id
        && (left.source_in_us - right.source_in_us).abs() <= TOLERANCE_US
        && (left.source_out_us - right.source_out_us).abs() <= TOLERANCE_US
        && (left.timeline_duration_us - right.timeline_duration_us).abs() <= TOLERANCE_US
        && left.hold_last_frame == right.hold_last_frame
        && left.generated == right.generated
}

fn audio_eq(actual: &[Clip], expected: Option<&Clip>, picture_start: i64) -> bool {
    match expected {
        None => actual.is_empty(),
        Some(expected) => {
            actual.len() == 1
                && media_eq(&actual[0], expected)
                && (actual[0].timeline_start_us - picture_start).abs() <= TOLERANCE_US
                && expected.sync_picture_clip_id.is_some() == actual[0].sync_picture_clip_id.is_some()
        }
    }
}

fn push_overlaps(clips: &mut [Clip]) -> Vec<String> {
    let mut order: Vec<usize> = (0..clips.len()).collect();
    order.sort_by_key(|index| (clips[*index].timeline_start_us, clips[*index].id.clone()));
    let mut pushed = Vec::new();
    for pair in order.windows(2) {
        let prev_end = clips[pair[0]].timeline_start_us + clips[pair[0]].timeline_duration_us;
        if clips[pair[1]].timeline_start_us < prev_end - TOLERANCE_US {
            let label = clips[pair[1]].label.clone();
            clips[pair[1]].timeline_start_us = prev_end;
            clips[pair[1]].sync_picture_clip_id = None;
            pushed.push(format!("「{label}」后移，避免和前面的声音叠在一起。"));
        }
    }
    pushed
}
