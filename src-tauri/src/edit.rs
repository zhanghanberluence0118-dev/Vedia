//! Timeline edits shared by tests: blade split, ripple delete and speed.
use crate::model::{clamp_speed, timeline_length, Project, ReviewMark, Shot, Take, MIN_SOURCE_US};
use crate::timeutil::new_id;

pub fn split_dialogue(text: &str, ratio: f64) -> (String, String) {
    if text.is_empty() {
        return (String::new(), String::new());
    }
    let chars: Vec<char> = text.chars().collect();
    let mut index = ((chars.len() as f64) * ratio.clamp(0.0, 1.0)).round() as usize;
    index = index.min(chars.len());
    let punct = |c: char| "，。！？、,.!?;；：: \t".contains(c);
    for delta in 0..=4 {
        if index >= delta && index - delta > 0 && punct(chars[index - delta - 1]) {
            index -= delta;
            break;
        }
        if index + delta < chars.len() && punct(chars[index + delta]) {
            index = index + delta + 1;
            break;
        }
    }
    (
        chars[..index].iter().collect(),
        chars[index..].iter().collect(),
    )
}

fn split_takes(takes: &[Take], source_delta: i64, right: bool) -> Vec<Take> {
    takes
        .iter()
        .map(|take| {
            let mut copy = take.clone();
            if right {
                copy.id = new_id();
            }
            let split_at = (copy.trim_in_us + source_delta).clamp(copy.trim_in_us, copy.trim_out_us);
            if right {
                copy.trim_in_us = split_at.min(copy.trim_out_us - 1);
            } else {
                copy.trim_out_us = split_at.max(copy.trim_in_us + 1);
            }
            copy
        })
        .collect()
}

fn remap_active(takes: &[Take], previous: &[Take], active: &Option<String>) -> Option<String> {
    let Some(active) = active else {
        return takes.first().map(|t| t.id.clone());
    };
    previous
        .iter()
        .position(|take| take.id == *active)
        .and_then(|index| takes.get(index).map(|take| take.id.clone()))
        .or_else(|| takes.first().map(|take| take.id.clone()))
}

fn split_marks(marks: &[ReviewMark], cut_us: i64, right: bool) -> Vec<ReviewMark> {
    marks
        .iter()
        .filter(|mark| {
            if right {
                mark.offset_us >= cut_us
            } else {
                mark.offset_us < cut_us
            }
        })
        .map(|mark| {
            let mut copy = mark.clone();
            if right {
                copy.id = new_id();
                copy.offset_us = (copy.offset_us - cut_us).max(0);
            }
            copy
        })
        .collect()
}

fn locate_shot_mut<'a>(
    project: &'a mut Project,
    shot_id: &str,
) -> Option<(&'a mut Vec<Shot>, usize)> {
    let active = project.active_episode_id.clone();
    let episode_index = project
        .episodes
        .iter()
        .position(|episode| episode.id == active)
        .unwrap_or(0);
    let episode = project.episodes.get_mut(episode_index)?;
    for scene in &mut episode.scenes {
        if let Some(index) = scene.shots.iter().position(|shot| shot.id == shot_id) {
            return Some((&mut scene.shots, index));
        }
    }
    None
}

pub fn split_shot_at(
    project: &mut Project,
    shot_id: &str,
    timeline_offset_us: i64,
    assembled_duration_us: i64,
) -> Result<String, String> {
    let assembled = project.assemble_active_episode();
    let current = assembled
        .iter()
        .find(|shot| shot.shot_id == shot_id)
        .ok_or_else(|| "找不到要切分的镜头".to_string())?;
    let speed = clamp_speed(current.speed);
    let source = if let Some(take) = current
        .picture_take
        .as_ref()
        .or(current.voice_take.as_ref())
    {
        (take.trim_out_us - take.trim_in_us).max(MIN_SOURCE_US)
    } else {
        ((assembled_duration_us as f64) * speed).round() as i64
    }
    .max(MIN_SOURCE_US);

    if timeline_offset_us <= 0 || timeline_offset_us >= assembled_duration_us {
        return Err("播放头不在镜头内部，无法切分".into());
    }
    let source_delta = ((timeline_offset_us as f64) * speed).round() as i64;
    if source_delta < MIN_SOURCE_US || source - source_delta < MIN_SOURCE_US {
        return Err("切分后片段过短，两侧都需至少保留 0.1 秒".into());
    }

    let ratio = if assembled_duration_us > 0 {
        timeline_offset_us as f64 / assembled_duration_us as f64
    } else {
        0.5
    };

    let (shots, index) =
        locate_shot_mut(project, shot_id).ok_or_else(|| "找不到要切分的镜头".to_string())?;
    let shot = &shots[index];
    let (left_text, right_text) = split_dialogue(&shot.dialogue_text, ratio);
    let left_fallback = ((shot.fallback_duration_us as f64) * ratio).round().max(1.0) as i64;
    let mut right = shot.clone();
    right.id = new_id();
    if !right.title.ends_with(" · 续") {
        right.title.push_str(" · 续");
    }
    right.dialogue_text = right_text;
    right.fallback_duration_us = (shot.fallback_duration_us - left_fallback).max(1);
    right.speed = speed;
    right.review_marks = split_marks(&shot.review_marks, timeline_offset_us, true);
    right.picture_takes = split_takes(&shot.picture_takes, source_delta, true);
    right.voice_takes = split_takes(&shot.voice_takes, source_delta, true);
    right.active_picture_id = remap_active(
        &right.picture_takes,
        &shot.picture_takes,
        &shot.active_picture_id,
    );
    right.active_voice_id =
        remap_active(&right.voice_takes, &shot.voice_takes, &shot.active_voice_id);
    let right_picture = right
        .picture_takes
        .iter()
        .find(|take| Some(&take.id) == right.active_picture_id.as_ref())
        .cloned();
    let right_voice = right
        .voice_takes
        .iter()
        .find(|take| Some(&take.id) == right.active_voice_id.as_ref())
        .cloned();
    for mark in &mut right.review_marks {
        if let Some(take) = &right_picture {
            mark.picture_id = Some(take.id.clone());
            mark.picture_in_us = take.trim_in_us;
        }
        if let Some(take) = &right_voice {
            mark.voice_id = Some(take.id.clone());
            mark.voice_in_us = take.trim_in_us;
        }
    }
    let right_id = right.id.clone();

    let shot = &mut shots[index];
    shot.dialogue_text = left_text;
    shot.fallback_duration_us = left_fallback;
    shot.speed = speed;
    shot.review_marks = split_marks(&shot.review_marks, timeline_offset_us, false);
    shot.picture_takes = split_takes(&shot.picture_takes, source_delta, false);
    shot.voice_takes = split_takes(&shot.voice_takes, source_delta, false);
    shots.insert(index + 1, right);
    for (i, item) in shots.iter_mut().enumerate() {
        item.number = (i + 1) as u32;
    }
    Ok(right_id)
}

pub fn ripple_delete_shots(project: &mut Project, shot_ids: &[String]) -> bool {
    if shot_ids.is_empty() {
        return false;
    }
    let active = project.active_episode_id.clone();
    let episode_index = project
        .episodes
        .iter()
        .position(|episode| episode.id == active)
        .unwrap_or(0);
    let Some(episode) = project.episodes.get_mut(episode_index) else {
        return false;
    };
    let mut removed = 0usize;
    for scene in &mut episode.scenes {
        let before = scene.shots.len();
        scene.shots.retain(|shot| !shot_ids.iter().any(|id| id == &shot.id));
        removed += before - scene.shots.len();
        for (i, shot) in scene.shots.iter_mut().enumerate() {
            shot.number = (i + 1) as u32;
        }
    }
    removed > 0
}

pub fn set_shot_speed(project: &mut Project, shot_ids: &[String], speed: f64) -> bool {
    let next = clamp_speed(speed);
    let mut changed = false;
    for episode in &mut project.episodes {
        for scene in &mut episode.scenes {
            for shot in &mut scene.shots {
                if !shot_ids.iter().any(|id| id == &shot.id) {
                    continue;
                }
                let previous = clamp_speed(shot.speed);
                if (previous - next).abs() < f64::EPSILON {
                    continue;
                }
                let scale = previous / next;
                shot.speed = next;
                for mark in &mut shot.review_marks {
                    mark.offset_us = ((mark.offset_us as f64) * scale).round().max(0.0) as i64;
                }
                changed = true;
            }
        }
    }
    changed
}

pub fn assembled_duration(project: &Project) -> i64 {
    project
        .assemble_active_episode()
        .iter()
        .map(|shot| shot.duration_us)
        .sum()
}

pub fn timeline_from_source(source_us: i64, speed: f64) -> i64 {
    timeline_length(source_us, speed)
}
