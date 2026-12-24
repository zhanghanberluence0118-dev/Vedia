use crate::error::VediaError;
use crate::model::{
    asset_duration_us, Asset, AssetKind, AudioMode, Clip, DurationStatus, Episode, Project, Shot,
    SlotName, TrackKind,
};
use crate::timeutil::{self, format_secs};

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct ShotTiming {
    pub duration_us: i64,
    pub picture_us: Option<i64>,
    pub voice_us: Option<i64>,
    pub status: DurationStatus,
    pub warning: Option<String>,
}

pub fn shot_timing(project: &Project, shot: &Shot) -> ShotTiming {
    let picture_us = current_span(project, shot, SlotName::Picture).filter(|_| {
        current_asset(project, shot, SlotName::Picture).is_some_and(|a| a.kind == AssetKind::Video)
    });
    let voice_us = current_span(project, shot, SlotName::Voice);
    let one = timeutil::frame_duration_us(&project.settings.fps).max(1);
    let (status, warning) = match (picture_us, voice_us) {
        (Some(picture), Some(voice)) if (picture - voice).abs() > one => {
            if shot.duration_acknowledged {
                (
                    DurationStatus::Ok,
                    Some(format!(
                        "已确认：画面 {} 秒，配音 {} 秒。",
                        format_secs(picture),
                        format_secs(voice)
                    )),
                )
            } else {
                (
                    DurationStatus::NeedsConfirm,
                    Some(format!(
                        "画面 {} 秒，配音 {} 秒，时长不一致。",
                        format_secs(picture),
                        format_secs(voice)
                    )),
                )
            }
        }
        _ => (DurationStatus::Ok, None),
    };
    let duration = if shot.duration_locked {
        shot.manual_duration_us.unwrap_or(3_000_000).max(one)
    } else if let Some(voice) = voice_us {
        voice.max(one)
    } else if let Some(picture) = current_span(project, shot, SlotName::Picture) {
        picture.max(one)
    } else {
        shot.manual_duration_us.unwrap_or(3_000_000).max(one)
    };
    ShotTiming {
        duration_us: duration,
        picture_us,
        voice_us,
        status,
        warning,
    }
}

pub fn sync_shot_flags(project: &mut Project, shot_id: &str) -> Result<(), VediaError> {
    let cloned = project.shot(shot_id)?.clone();
    let timing = shot_timing(project, &cloned);
    let shot = project.shot_mut(shot_id)?;
    shot.duration_status = timing.status;
    shot.duration_warning = timing.warning;
    Ok(())
}

pub fn all_timings(project: &Project) -> std::collections::HashMap<String, ShotTiming> {
    let mut map = std::collections::HashMap::new();
    for episode in &project.episodes {
        for scene in &episode.scenes {
            for shot in &scene.shots {
                map.insert(shot.id.clone(), shot_timing(project, shot));
            }
        }
    }
    map
}

fn current_asset<'a>(project: &'a Project, shot: &Shot, slot: SlotName) -> Option<&'a Asset> {
    let version = shot.slot(slot).current()?;
    project.assets.iter().find(|a| a.id == version.asset_id)
}

fn current_span(project: &Project, shot: &Shot, slot: SlotName) -> Option<i64> {
    let version = shot.slot(slot).current()?;
    let asset = project.assets.iter().find(|a| a.id == version.asset_id)?;
    let inn = version.source_in_us.max(0);
    let out = if let Some(out) = version.source_out_us {
        out
    } else if let Some(dur) = asset_duration_us(asset) {
        dur
    } else {
        return None;
    };
    if out <= inn {
        None
    } else {
        Some(out - inn)
    }
}

pub fn check_source_range(asset: &Asset, inn: i64, out: i64) -> Result<(), VediaError> {
    if inn < 0 || out <= inn {
        return Err(VediaError::new(
            "invalid_trim",
            "出点必须大于入点，入点不能小于 0。时间线没有被修改。",
        ));
    }
    if asset.kind == AssetKind::Image {
        if out - inn > 30 * 60 * 1_000_000 {
            return Err(VediaError::new("invalid_trim", "图片镜头最长 30 分钟。"));
        }
        return Ok(());
    }
    if let Some(dur) = asset_duration_us(asset) {
        if out > dur + 2_000 {
            return Err(VediaError::new(
                "invalid_trim",
                format!(
                    "出点超出素材时长（素材 {} 秒）。时间线没有被修改。",
                    format_secs(dur)
                ),
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct PlaceRequest {
    pub asset_id: String,
    pub track: TrackKind,
    pub timeline_start_us: Option<i64>,
    pub source_in_us: Option<i64>,
    pub source_out_us: Option<i64>,
}

pub fn place_clip(project: &mut Project, request: PlaceRequest) -> Result<String, VediaError> {
    let asset = project.asset(&request.asset_id)?.clone();
    if asset.kind == AssetKind::Subtitle {
        return Err(VediaError::new(
            "wrong_kind",
            "字幕文件会进入当前集的字幕轨，不能放到画面或声音轨道上。",
        ));
    }
    if request.track == TrackKind::Picture
        && !matches!(asset.kind, AssetKind::Video | AssetKind::Image)
    {
        return Err(VediaError::new("wrong_kind", "画面轨只接受视频或图片。"));
    }
    if request.track.is_audio() && !asset.probe.as_ref().is_some_and(|p| p.has_audio) {
        return Err(VediaError::new(
            "wrong_kind",
            "这条素材没有音轨，不能放到声音轨道。",
        ));
    }
    let source_in = request.source_in_us.unwrap_or(0);
    let source_out = request.source_out_us.unwrap_or_else(|| {
        if asset.kind == AssetKind::Image {
            source_in + 3_000_000
        } else {
            asset_duration_us(&asset).unwrap_or(source_in + 3_000_000)
        }
    });
    check_source_range(&asset, source_in, source_out)?;
    let duration = source_out - source_in;
    let clip_id = timeutil::new_id();
    let has_audio = asset.probe.as_ref().is_some_and(|p| p.has_audio);
    let index = project.active_index()?;
    {
        let episode = &mut project.episodes[index];
        let track = episode.track_mut(request.track)?;
        if track.locked {
            return Err(VediaError::new("locked", "这条轨道已锁定。"));
        }
        let mut start = request.timeline_start_us.unwrap_or(0).max(0);
        if request.track == TrackKind::Picture {
            start = track
                .clips
                .iter()
                .map(|c| c.timeline_start_us + c.timeline_duration_us)
                .max()
                .unwrap_or(0);
        }
        let clip = Clip {
            id: clip_id.clone(),
            asset_id: Some(asset.id.clone()),
            shot_id: None,
            version_id: None,
            sync_picture_clip_id: None,
            source_in_us: source_in,
            source_out_us: source_out,
            timeline_start_us: start,
            timeline_duration_us: duration,
            hold_last_frame: false,
            enabled: true,
            label: asset.original_name,
            generated: None,
        };
        if request.track != TrackKind::Picture {
            ensure_no_overlap(&track.clips, &clip, None)?;
        }
        track.clips.push(clip);
    }
    if request.track == TrackKind::Picture {
        let episode = &mut project.episodes[index];
        ripple_picture(episode);
        if has_audio {
            attach_linked_original(episode, &clip_id)?;
        }
    }
    Ok(clip_id)
}

fn attach_linked_original(episode: &mut Episode, picture_id: &str) -> Result<(), VediaError> {
    let picture = episode
        .track(TrackKind::Picture)?
        .clips
        .iter()
        .find(|c| c.id == picture_id)
        .cloned()
        .ok_or_else(|| VediaError::new("not_found", "画面片段不存在"))?;
    let Some(asset_id) = picture.asset_id.clone() else {
        return Ok(());
    };
    let audio = Clip {
        id: timeutil::new_id(),
        asset_id: Some(asset_id),
        shot_id: picture.shot_id.clone(),
        version_id: picture.version_id.clone(),
        sync_picture_clip_id: Some(picture.id.clone()),
        source_in_us: picture.source_in_us,
        source_out_us: picture.source_out_us,
        timeline_start_us: picture.timeline_start_us,
        timeline_duration_us: picture.source_out_us - picture.source_in_us,
        hold_last_frame: false,
        enabled: true,
        label: picture.label.clone(),
        generated: None,
    };
    let track = episode.track_mut(TrackKind::Original)?;
    if track.locked {
        return Ok(());
    }
    if ensure_no_overlap(&track.clips, &audio, None).is_err() {
        return Ok(());
    }
    track.clips.push(audio);
    Ok(())
}

pub fn patch_clip(
    project: &mut Project,
    clip_id: &str,
    source_in_us: Option<i64>,
    source_out_us: Option<i64>,
    timeline_start_us: Option<i64>,
    timeline_duration_us: Option<i64>,
    detach: bool,
) -> Result<(), VediaError> {
    let index = project.active_index()?;
    let (kind, clip_index, asset_id, current_in, current_out, locked) = {
        let episode = &project.episodes[index];
        let (kind, clip_index) = find_clip(episode, clip_id)?;
        let clip = &episode.track(kind)?.clips[clip_index];
        (
            kind,
            clip_index,
            clip.asset_id.clone(),
            clip.source_in_us,
            clip.source_out_us,
            episode.track(kind)?.locked,
        )
    };
    if locked {
        return Err(VediaError::new("locked", "这条轨道已锁定。"));
    }
    let inn = source_in_us.unwrap_or(current_in);
    let out = source_out_us.unwrap_or(current_out);
    let Some(asset_id) = asset_id else {
        return Err(VediaError::new("invalid_trim", "黑场没有入出点可改"));
    };
    let asset = project.asset(&asset_id)?.clone();
    check_source_range(&asset, inn, out)?;
    let span = out - inn;
    let (timeline, hold) = match timeline_duration_us {
        Some(duration) => {
            if duration <= 0 {
                return Err(VediaError::new("invalid_trim", "片段时长必须大于 0。"));
            }
            if duration + 1_000 < span {
                return Err(VediaError::new(
                    "invalid_trim",
                    "时间线不能比入点到出点更短。时间线没有被修改。",
                ));
            }
            if duration > 30 * 60 * 1_000_000 {
                return Err(VediaError::new("invalid_trim", "单个片段最长 30 分钟。"));
            }
            (duration, duration > span + 1_000)
        }
        None => (span, false),
    };
    let episode = &mut project.episodes[index];
    if kind == TrackKind::Picture {
        let clip = &mut episode.track_mut(kind)?.clips[clip_index];
        clip.source_in_us = inn;
        clip.source_out_us = out;
        clip.timeline_duration_us = if hold { timeline } else { span };
        clip.hold_last_frame = hold;
        ripple_picture(episode);
        resync_linked(episode)?;
    } else {
        let mut updated = episode.track(kind)?.clips[clip_index].clone();
        updated.source_in_us = inn;
        updated.source_out_us = out;
        updated.timeline_duration_us = if hold { timeline } else { span };
        updated.hold_last_frame = hold;
        if let Some(start) = timeline_start_us {
            updated.timeline_start_us = start.max(0);
        }
        if detach {
            updated.sync_picture_clip_id = None;
        }
        let others = episode.track(kind)?.clips.clone();
        ensure_no_overlap(&others, &updated, Some(&updated.id))?;
        episode.track_mut(kind)?.clips[clip_index] = updated;
    }
    Ok(())
}

pub fn delete_clip(project: &mut Project, clip_id: &str) -> Result<(), VediaError> {
    let index = project.active_index()?;
    let episode = &mut project.episodes[index];
    let (kind, _) = find_clip(episode, clip_id)?;
    if episode.track(kind)?.locked {
        return Err(VediaError::new("locked", "这条轨道已锁定。"));
    }
    if kind == TrackKind::Picture {
        for track in &mut episode.tracks {
            track
                .clips
                .retain(|c| c.id != clip_id && c.sync_picture_clip_id.as_deref() != Some(clip_id));
        }
        ripple_picture(episode);
        resync_linked(episode)?;
    } else {
        episode.track_mut(kind)?.clips.retain(|c| c.id != clip_id);
    }
    Ok(())
}

pub fn split_clip(project: &mut Project, clip_id: &str, at_us: i64) -> Result<String, VediaError> {
    let index = project.active_index()?;
    let fps = project.settings.fps.clone();
    let min_us = timeutil::frame_duration_us(&fps).max(1);
    let (kind, clip_index, locked) = {
        let episode = &project.episodes[index];
        let (kind, clip_index) = find_clip(episode, clip_id)?;
        (kind, clip_index, episode.track(kind)?.locked)
    };
    if locked {
        return Err(VediaError::new("locked", "这条轨道已锁定。"));
    }
    let original = project.episodes[index].track(kind)?.clips[clip_index].clone();
    let (left, right) = split_one(&original, at_us, min_us)?;
    let right_id = right.id.clone();
    if kind == TrackKind::Picture {
        let linked: Vec<Clip> = {
            let episode = &project.episodes[index];
            episode
                .tracks
                .iter()
                .filter(|track| track.kind != TrackKind::Picture)
                .flat_map(|track| track.clips.iter().cloned())
                .filter(|clip| clip.sync_picture_clip_id.as_deref() == Some(clip_id))
                .collect()
        };
        let media_end = original.timeline_start_us + (original.source_out_us - original.source_in_us);
        let duplicate_audio = at_us < media_end - min_us
            && right.source_out_us - right.source_in_us > min_us
            && left.source_out_us - left.source_in_us > 0;
        {
            let episode = &mut project.episodes[index];
            let clips = &mut episode.track_mut(kind)?.clips;
            clips[clip_index] = left;
            clips.insert(clip_index + 1, right);
        }
        if duplicate_audio {
            for audio in linked {
                let Some((audio_kind, audio_index)) = find_clip(&project.episodes[index], &audio.id).ok() else {
                    continue;
                };
                if project.episodes[index]
                    .track(audio_kind)
                    .is_ok_and(|track| track.locked)
                {
                    continue;
                }
                let mut follow = audio;
                follow.id = timeutil::new_id();
                follow.sync_picture_clip_id = Some(right_id.clone());
                let episode = &mut project.episodes[index];
                episode.track_mut(audio_kind)?.clips.insert(audio_index + 1, follow);
            }
        }
        let episode = &mut project.episodes[index];
        ripple_picture(episode);
        resync_linked(episode)?;
    } else {
        let mut left = left;
        let mut right = right;
        left.sync_picture_clip_id = None;
        right.sync_picture_clip_id = None;
        let episode = &mut project.episodes[index];
        let clips = &mut episode.track_mut(kind)?.clips;
        clips[clip_index] = left.clone();
        ensure_no_overlap(clips, &right, Some(&right.id))?;
        clips.insert(clip_index + 1, right);
    }
    Ok(right_id)
}

fn split_one(clip: &Clip, at_us: i64, min_us: i64) -> Result<(Clip, Clip), VediaError> {
    let start = clip.timeline_start_us;
    let end = start + clip.timeline_duration_us;
    if at_us < start + min_us || at_us > end - min_us {
        return Err(VediaError::new(
            "invalid_trim",
            "播放头要落在片段中间，两端至少留一帧。时间线没有被修改。",
        ));
    }
    let left_timeline = at_us - start;
    let right_timeline = end - at_us;
    let media = (clip.source_out_us - clip.source_in_us).max(0);
    let mut left = clip.clone();
    let mut right = clip.clone();
    right.id = timeutil::new_id();
    right.timeline_start_us = at_us;
    if left_timeline + 1_000 >= media {
        let tail = min_us.min(media).max(1);
        left.timeline_duration_us = left_timeline;
        left.hold_last_frame = left_timeline > media + 1_000 || clip.hold_last_frame;
        right.source_in_us = clip.source_out_us - tail;
        right.source_out_us = clip.source_out_us;
        right.timeline_duration_us = right_timeline;
        right.hold_last_frame = right_timeline > tail + 1_000;
    } else {
        left.source_out_us = clip.source_in_us + left_timeline;
        left.timeline_duration_us = left_timeline;
        left.hold_last_frame = false;
        right.source_in_us = left.source_out_us;
        right.timeline_duration_us = right_timeline;
        let right_media = right.source_out_us - right.source_in_us;
        right.hold_last_frame = right_timeline > right_media + 1_000;
    }
    if left.timeline_duration_us <= 0 || right.timeline_duration_us <= 0 {
        return Err(VediaError::new(
            "invalid_trim",
            "分割后的片段时长必须大于 0。时间线没有被修改。",
        ));
    }
    Ok((left, right))
}

pub fn move_clip(project: &mut Project, clip_id: &str, direction: i32) -> Result<bool, VediaError> {
    if direction == 0 {
        return Ok(false);
    }
    let index = project.active_index()?;
    let (kind, _) = find_clip(&project.episodes[index], clip_id)?;
    let sorted = sorted_clip_ids(&project.episodes[index], kind);
    let from = sorted
        .iter()
        .position(|id| id == clip_id)
        .ok_or_else(|| VediaError::new("not_found", "片段不存在"))?;
    let to = from as i32 + direction;
    if to < 0 || to >= sorted.len() as i32 {
        return Ok(false);
    }
    move_clip_to(project, clip_id, to as usize)
}

pub fn move_clip_to(project: &mut Project, clip_id: &str, to_index: usize) -> Result<bool, VediaError> {
    let index = project.active_index()?;
    let (kind, locked) = {
        let episode = &project.episodes[index];
        let (kind, _) = find_clip(episode, clip_id)?;
        (kind, episode.track(kind)?.locked)
    };
    if locked {
        return Err(VediaError::new("locked", "这条轨道已锁定。"));
    }
    let episode = &mut project.episodes[index];
    if kind == TrackKind::Picture {
        let mut clips = episode.track(kind)?.clips.clone();
        clips.sort_by_key(|clip| (clip.timeline_start_us, clip.id.clone()));
        let from = clips
            .iter()
            .position(|clip| clip.id == clip_id)
            .ok_or_else(|| VediaError::new("not_found", "片段不存在"))?;
        let to_index = to_index.min(clips.len().saturating_sub(1));
        if from == to_index {
            return Ok(false);
        }
        let clip = clips.remove(from);
        clips.insert(to_index, clip);
        for (position, clip) in clips.iter_mut().enumerate() {
            clip.timeline_start_us = position as i64;
        }
        episode.track_mut(kind)?.clips = clips;
        ripple_picture(episode);
        resync_linked(episode)?;
        return Ok(true);
    }
    let mut clips = episode.track(kind)?.clips.clone();
    clips.sort_by_key(|clip| (clip.timeline_start_us, clip.id.clone()));
    let from = clips
        .iter()
        .position(|clip| clip.id == clip_id)
        .ok_or_else(|| VediaError::new("not_found", "片段不存在"))?;
    let to_index = to_index.min(clips.len().saturating_sub(1));
    if from == to_index {
        return Ok(false);
    }
    let step = if to_index > from { 1 } else { -1 };
    let mut cursor = from as i32;
    let starts_before: Vec<(String, i64)> = clips
        .iter()
        .map(|clip| (clip.id.clone(), clip.timeline_start_us))
        .collect();
    while cursor != to_index as i32 {
        let next = cursor + step;
        swap_adjacent_audio(&mut clips, cursor.min(next) as usize);
        cursor = next;
    }
    for clip in &mut clips {
        let moved = starts_before
            .iter()
            .any(|(id, start)| id == &clip.id && *start != clip.timeline_start_us);
        if moved {
            clip.sync_picture_clip_id = None;
        }
    }
    let snapshot = clips.clone();
    for clip in &snapshot {
        ensure_no_overlap(&snapshot, clip, Some(&clip.id))?;
    }
    episode.track_mut(kind)?.clips = clips;
    Ok(true)
}

fn swap_adjacent_audio(clips: &mut [Clip], earlier: usize) {
    let gap = (clips[earlier + 1].timeline_start_us
        - (clips[earlier].timeline_start_us + clips[earlier].timeline_duration_us))
    .max(0);
    let start = clips[earlier].timeline_start_us;
    clips.swap(earlier, earlier + 1);
    clips[earlier].timeline_start_us = start;
    clips[earlier + 1].timeline_start_us =
        start + clips[earlier].timeline_duration_us + gap;
}

fn sorted_clip_ids(episode: &Episode, kind: TrackKind) -> Vec<String> {
    let mut clips = episode
        .track(kind)
        .map(|track| track.clips.clone())
        .unwrap_or_default();
    clips.sort_by_key(|clip| (clip.timeline_start_us, clip.id.clone()));
    clips.into_iter().map(|clip| clip.id).collect()
}

pub fn resolve_duration(project: &mut Project, shot_id: &str, action: &str) -> Result<(), VediaError> {
    match action {
        "accept" => {
            project.shot_mut(shot_id)?.duration_acknowledged = true;
            sync_shot_flags(project, shot_id)?;
            Ok(())
        }
        "shorten_longer" => shorten_longer(project, shot_id),
        _ => Err(VediaError::new(
            "invalid_action",
            "处理时长只能是 accept（保持现状）或 shorten_longer（把较长的一条收到和另一条一样长）。",
        )),
    }
}

fn shorten_longer(project: &mut Project, shot_id: &str) -> Result<(), VediaError> {
    let shot = project.shot(shot_id)?.clone();
    let timing = shot_timing(project, &shot);
    let (Some(picture_us), Some(voice_us)) = (timing.picture_us, timing.voice_us) else {
        return Err(VediaError::new(
            "invalid_trim",
            "要缩短较长的一条，这个镜头需要同时有视频画面和配音时长。图片画面没有可截的时长。",
        ));
    };
    let one = timeutil::frame_duration_us(&project.settings.fps).max(1);
    if (picture_us - voice_us).abs() <= one {
        project.shot_mut(shot_id)?.duration_acknowledged = false;
        sync_shot_flags(project, shot_id)?;
        return Ok(());
    }
    let (slot, keep) = if picture_us > voice_us {
        (SlotName::Picture, voice_us)
    } else {
        (SlotName::Voice, picture_us)
    };
    let version_id = project
        .shot(shot_id)?
        .slot(slot)
        .current_version_id
        .clone()
        .ok_or_else(|| VediaError::new("not_found", "这个槽位没有当前版本"))?;
    let asset_id = project
        .shot(shot_id)?
        .slot(slot)
        .versions
        .iter()
        .find(|version| version.id == version_id)
        .map(|version| version.asset_id.clone())
        .ok_or_else(|| VediaError::new("not_found", "版本不存在"))?;
    let asset = project.asset(&asset_id)?.clone();
    let inn = project
        .shot(shot_id)?
        .slot(slot)
        .versions
        .iter()
        .find(|version| version.id == version_id)
        .map(|version| version.source_in_us)
        .unwrap_or(0);
    let new_out = inn + keep;
    check_source_range(&asset, inn, new_out)?;
    {
        let version = project
            .shot_mut(shot_id)?
            .slot_mut(slot)
            .versions
            .iter_mut()
            .find(|version| version.id == version_id)
            .ok_or_else(|| VediaError::new("not_found", "版本不存在"))?;
        version.source_out_us = Some(new_out);
    }
    project.shot_mut(shot_id)?.duration_acknowledged = false;
    sync_shot_flags(project, shot_id)?;
    Ok(())
}

pub fn set_track_muted(
    project: &mut Project,
    kind: TrackKind,
    muted: bool,
) -> Result<(), VediaError> {
    let index = project.active_index()?;
    project.episodes[index].track_mut(kind)?.muted = muted;
    Ok(())
}

pub(crate) struct AssembledShot {
    pub picture: Clip,
    pub voice: Option<Clip>,
    pub original: Option<Clip>,
}

/// Picture, voice, and original clips for one shot, as `assemble_active` would place them.
pub(crate) fn assemble_shot(
    project: &Project,
    shot: &Shot,
    cursor: i64,
) -> Result<AssembledShot, VediaError> {
    let timing = shot_timing(project, shot);
    let picture_clip_id = timeutil::new_id();
    let picture = if let Some(version) = shot.slots.picture.current().cloned() {
        let asset = project.asset(&version.asset_id)?.clone();
        if matches!(asset.kind, AssetKind::Video | AssetKind::Image) {
            build_picture_clip(
                &asset,
                &version,
                &shot.id,
                &picture_clip_id,
                &shot.title,
                cursor,
                timing.duration_us,
            )?
        } else {
            black_clip(
                &picture_clip_id,
                &shot.id,
                &shot.title,
                cursor,
                timing.duration_us,
            )
        }
    } else {
        black_clip(
            &picture_clip_id,
            &shot.id,
            &shot.title,
            cursor,
            timing.duration_us,
        )
    };
    let mut voice = None;
    if matches!(shot.audio_mode, AudioMode::Narration | AudioMode::Mixed) {
        if let Some(version) = shot.slots.voice.current() {
            if let Ok(asset) = project.asset(&version.asset_id) {
                if asset.probe.as_ref().is_some_and(|p| p.has_audio) {
                    if let Some((inn, out)) =
                        version_bounds(asset, version.source_in_us, version.source_out_us)
                    {
                        let use_out = inn + (out - inn).min(timing.duration_us);
                        voice = Some(audio_clip(
                            asset,
                            Some(shot.id.clone()),
                            Some(version.id.clone()),
                            None,
                            inn,
                            use_out,
                            cursor,
                            &format!("{} 配音", shot.title),
                        ));
                    }
                }
            }
        }
    }
    let mut original = None;
    if matches!(shot.audio_mode, AudioMode::Original | AudioMode::Mixed) {
        if let Some(version) = shot.slots.original.current().cloned() {
            if let Ok(asset) = project.asset(&version.asset_id) {
                if let Some((inn, out)) =
                    version_bounds(asset, version.source_in_us, version.source_out_us)
                {
                    let use_out = inn + (out - inn).min(timing.duration_us);
                    original = Some(audio_clip(
                        asset,
                        Some(shot.id.clone()),
                        Some(version.id.clone()),
                        Some(picture.id.clone()),
                        inn,
                        use_out,
                        cursor,
                        &format!("{} 原声", shot.title),
                    ));
                }
            }
        } else if let Some(asset_id) = picture.asset_id.clone() {
            if let Ok(asset) = project.asset(&asset_id) {
                if asset.probe.as_ref().is_some_and(|p| p.has_audio) {
                    original = Some(audio_clip(
                        asset,
                        Some(shot.id.clone()),
                        picture.version_id.clone(),
                        Some(picture.id.clone()),
                        picture.source_in_us,
                        picture.source_out_us,
                        cursor,
                        &format!("{} 原声", shot.title),
                    ));
                }
            }
        }
    }
    Ok(AssembledShot {
        picture,
        voice,
        original,
    })
}

pub fn assemble_active(project: &mut Project) -> Result<(), VediaError> {
    let index = project.active_index()?;
    let shots: Vec<Shot> = project.episodes[index]
        .scenes
        .iter()
        .flat_map(|scene| scene.shots.clone())
        .collect();
    let mut picture_clips = Vec::new();
    let mut voice_clips = Vec::new();
    let mut original_clips = Vec::new();
    let mut cursor = 0i64;
    for shot in &shots {
        let timing = shot_timing(project, shot);
        let built = assemble_shot(project, shot, cursor)?;
        picture_clips.push(built.picture);
        if let Some(clip) = built.voice {
            voice_clips.push(clip);
        }
        if let Some(clip) = built.original {
            original_clips.push(clip);
        }
        cursor += timing.duration_us;
    }
    {
        let episode = &mut project.episodes[index];
        episode.track_mut(TrackKind::Picture)?.clips = picture_clips;
        episode.track_mut(TrackKind::Voice)?.clips = voice_clips;
        episode.track_mut(TrackKind::Original)?.clips = original_clips;
    }
    let ids: Vec<String> = shots.iter().map(|s| s.id.clone()).collect();
    for id in ids {
        sync_shot_flags(project, &id)?;
    }
    Ok(())
}

fn build_picture_clip(
    asset: &Asset,
    version: &crate::model::AssetVersion,
    shot_id: &str,
    clip_id: &str,
    title: &str,
    start: i64,
    shot_duration: i64,
) -> Result<Clip, VediaError> {
    let inn = version.source_in_us.max(0);
    if asset.kind == AssetKind::Image {
        let _ = inn;
        return Ok(Clip {
            id: clip_id.to_string(),
            asset_id: Some(asset.id.clone()),
            shot_id: Some(shot_id.to_string()),
            version_id: Some(version.id.clone()),
            sync_picture_clip_id: None,
            source_in_us: 0,
            source_out_us: shot_duration,
            timeline_start_us: start,
            timeline_duration_us: shot_duration,
            hold_last_frame: false,
            enabled: true,
            label: title.to_string(),
            generated: None,
        });
    }
    let media_out = version
        .source_out_us
        .or(asset_duration_us(asset))
        .unwrap_or(inn);
    let available = (media_out - inn).max(0);
    if available <= 0 {
        return Ok(black_clip(clip_id, shot_id, title, start, shot_duration));
    }
    let (out, timeline, hold) = if available + 1_000 < shot_duration {
        (inn + available, shot_duration, true)
    } else if available > shot_duration {
        (inn + shot_duration, shot_duration, false)
    } else {
        (inn + available, available, false)
    };
    Ok(Clip {
        id: clip_id.to_string(),
        asset_id: Some(asset.id.clone()),
        shot_id: Some(shot_id.to_string()),
        version_id: Some(version.id.clone()),
        sync_picture_clip_id: None,
        source_in_us: inn,
        source_out_us: out,
        timeline_start_us: start,
        timeline_duration_us: timeline,
        hold_last_frame: hold,
        enabled: true,
        label: title.to_string(),
        generated: None,
    })
}

fn black_clip(id: &str, shot_id: &str, title: &str, start: i64, duration: i64) -> Clip {
    Clip {
        id: id.to_string(),
        asset_id: None,
        shot_id: Some(shot_id.to_string()),
        version_id: None,
        sync_picture_clip_id: None,
        source_in_us: 0,
        source_out_us: duration,
        timeline_start_us: start,
        timeline_duration_us: duration,
        hold_last_frame: false,
        enabled: true,
        label: format!("{title}（无画面）"),
        generated: Some("black".into()),
    }
}

fn version_bounds(asset: &Asset, inn: i64, out: Option<i64>) -> Option<(i64, i64)> {
    let out = out.or(asset_duration_us(asset))?;
    if out <= inn {
        None
    } else {
        Some((inn, out))
    }
}

fn audio_clip(
    asset: &Asset,
    shot_id: Option<String>,
    version_id: Option<String>,
    sync_picture_clip_id: Option<String>,
    inn: i64,
    out: i64,
    start: i64,
    label: &str,
) -> Clip {
    Clip {
        id: timeutil::new_id(),
        asset_id: Some(asset.id.clone()),
        shot_id,
        version_id,
        sync_picture_clip_id,
        source_in_us: inn,
        source_out_us: out,
        timeline_start_us: start,
        timeline_duration_us: out - inn,
        hold_last_frame: false,
        enabled: true,
        label: label.to_string(),
        generated: None,
    }
}

fn find_clip(episode: &Episode, clip_id: &str) -> Result<(TrackKind, usize), VediaError> {
    for track in &episode.tracks {
        if let Some(index) = track.clips.iter().position(|c| c.id == clip_id) {
            return Ok((track.kind, index));
        }
    }
    Err(VediaError::new("not_found", "片段不存在"))
}

pub fn ripple_picture(episode: &mut Episode) {
    let track = episode.track_mut(TrackKind::Picture).ok();
    let Some(track) = track else { return };
    track
        .clips
        .sort_by_key(|c| (c.timeline_start_us, c.id.clone()));
    let mut cursor = 0i64;
    for clip in &mut track.clips {
        clip.timeline_start_us = cursor;
        cursor += clip.timeline_duration_us;
    }
}

pub fn resync_linked(episode: &mut Episode) -> Result<(), VediaError> {
    let pictures: Vec<Clip> = episode.track(TrackKind::Picture)?.clips.clone();
    for kind in [
        TrackKind::Voice,
        TrackKind::Original,
        TrackKind::SoundEffect,
        TrackKind::Music,
    ] {
        let clips = &mut episode.track_mut(kind)?.clips;
        for clip in clips.iter_mut() {
            let Some(picture_id) = clip.sync_picture_clip_id.clone() else {
                continue;
            };
            if let Some(picture) = pictures.iter().find(|p| p.id == picture_id) {
                clip.timeline_start_us = picture.timeline_start_us;
                clip.source_in_us = picture.source_in_us;
                clip.source_out_us = picture.source_out_us;
                clip.timeline_duration_us = picture.source_out_us - picture.source_in_us;
                clip.hold_last_frame = false;
            }
        }
        let snapshot = clips.clone();
        for clip in &snapshot {
            ensure_no_overlap(&snapshot, clip, Some(&clip.id))?;
        }
    }
    Ok(())
}

fn ensure_no_overlap(
    existing: &[Clip],
    candidate: &Clip,
    ignore_id: Option<&str>,
) -> Result<(), VediaError> {
    let start = candidate.timeline_start_us;
    let end = start + candidate.timeline_duration_us;
    for other in existing {
        if Some(other.id.as_str()) == ignore_id {
            continue;
        }
        let other_end = other.timeline_start_us + other.timeline_duration_us;
        let overlaps = start < other_end - 1_000 && other.timeline_start_us < end - 1_000;
        if overlaps {
            return Err(VediaError::new(
                "overlap",
                "这条轨道上的片段重叠了。配音、原声、音效和音乐在第一阶段不能叠在同一轨上。",
            ));
        }
    }
    Ok(())
}

/// Put one shot at the end of the picture track. Other shots' clips stay as they are.
pub fn append_shot(project: &mut Project, shot_id: &str) -> Result<String, VediaError> {
    let shot = project.shot(shot_id)?.clone();
    let version = shot.slots.picture.current().cloned().ok_or_else(|| {
        VediaError::new("no_picture", "这一镜还没有画面，不能放到时间线上。")
    })?;
    let asset = project.asset(&version.asset_id)?;
    if !matches!(asset.kind, AssetKind::Video | AssetKind::Image) {
        return Err(VediaError::new("no_picture", "这一镜的画面不是视频或图片。"));
    }
    let episode_index = project.shot_location(shot_id)?.0;
    let episode = &project.episodes[episode_index];
    for kind in [TrackKind::Picture, TrackKind::Voice, TrackKind::Original] {
        if episode.track(kind)?.locked {
            return Err(VediaError::new("locked", "轨道已锁定，这一镜没有放上去。"));
        }
    }
    if episode
        .track(TrackKind::Picture)?
        .clips
        .iter()
        .any(|clip| clip.shot_id.as_deref() == Some(shot_id))
    {
        return Ok("这一镜已经在时间线上。".into());
    }
    let cursor = picture_timeline_end(episode);
    let built = assemble_shot(project, &shot, cursor)?;
    let AssembledShot {
        picture,
        voice,
        original,
    } = built;
    {
        let episode = &mut project.episodes[episode_index];
        episode.track_mut(TrackKind::Picture)?.clips.push(picture);
        ripple_picture(episode);
        if let Some(voice) = voice {
            episode.track_mut(TrackKind::Voice)?.clips.push(voice);
        }
        if let Some(mut original) = original {
            let picture_id = episode
                .track(TrackKind::Picture)?
                .clips
                .iter()
                .find(|clip| clip.shot_id.as_deref() == Some(shot_id))
                .map(|clip| clip.id.clone());
            original.sync_picture_clip_id = picture_id;
            episode.track_mut(TrackKind::Original)?.clips.push(original);
        }
        for kind in [TrackKind::Voice, TrackKind::Original, TrackKind::SoundEffect, TrackKind::Music] {
            let clips = &mut episode.track_mut(kind)?.clips;
            nudge_overlaps(clips);
        }
    }
    Ok("已把这一镜接到画面末尾。其他镜头的剪辑没动。".into())
}

fn nudge_overlaps(clips: &mut [Clip]) {
    let mut order: Vec<usize> = (0..clips.len()).collect();
    order.sort_by_key(|index| (clips[*index].timeline_start_us, clips[*index].id.clone()));
    for pair in order.windows(2) {
        let prev_end = clips[pair[0]].timeline_start_us + clips[pair[0]].timeline_duration_us;
        if clips[pair[1]].timeline_start_us < prev_end - 1_000 {
            clips[pair[1]].timeline_start_us = prev_end;
        }
    }
}

pub fn sync_following_cues(before: &Project, after: &mut Project) {
    let old_episodes: Vec<(String, Vec<(String, i64, i64)>)> = before
        .episodes
        .iter()
        .map(|episode| (episode.id.clone(), picture_spans(episode)))
        .collect();
    for episode in &mut after.episodes {
        let old = old_episodes
            .iter()
            .find(|(id, _)| id == &episode.id)
            .map(|(_, spans)| spans.as_slice())
            .unwrap_or(&[]);
        let new = picture_spans(episode);
        let shot_ids: Vec<String> = episode
            .scenes
            .iter()
            .flat_map(|scene| scene.shots.iter().map(|shot| shot.id.clone()))
            .collect();
        let mut drop_ids = Vec::new();
        for cue in &mut episode.subtitles {
            let Some(shot_id) = cue.shot_id.clone() else {
                continue;
            };
            if !cue.follows_shot {
                if !shot_ids.iter().any(|id| id == &shot_id) {
                    cue.shot_id = None;
                }
                continue;
            }
            let old_span = old.iter().find(|(id, _, _)| id == &shot_id).map(|(_, s, e)| (*s, *e));
            let new_span = new.iter().find(|(id, _, _)| id == &shot_id).map(|(_, s, e)| (*s, *e));
            match (old_span, new_span) {
                (Some((old_start, old_end)), Some((new_start, new_end)))
                    if old_start != new_start || old_end != new_end =>
                {
                    let covered = (cue.start_us - old_start).abs() <= 2_000
                        && (cue.end_us - old_end).abs() <= 2_000;
                    if covered {
                        cue.start_us = new_start;
                        cue.end_us = new_end.max(new_start + 1);
                    } else {
                        let delta = new_start - old_start;
                        cue.start_us += delta;
                        cue.end_us += delta;
                        if cue.end_us > new_end {
                            cue.end_us = new_end;
                        }
                        if cue.end_us <= cue.start_us {
                            drop_ids.push(cue.id.clone());
                        }
                    }
                }
                (None, Some((new_start, new_end))) => {
                    let inside = cue.start_us >= new_start && cue.start_us < new_end;
                    if !inside {
                        let length = (cue.end_us - cue.start_us).min(new_end - new_start).max(1);
                        cue.start_us = new_start;
                        cue.end_us = new_start + length;
                    }
                }
                (Some(_), None) => drop_ids.push(cue.id.clone()),
                _ => {}
            }
        }
        episode.subtitles.retain(|cue| !drop_ids.contains(&cue.id));
    }
}

fn picture_spans(episode: &Episode) -> Vec<(String, i64, i64)> {
    let Ok(track) = episode.track(TrackKind::Picture) else {
        return Vec::new();
    };
    let mut spans: Vec<(String, i64, i64)> = Vec::new();
    for clip in &track.clips {
        let Some(shot_id) = clip.shot_id.clone() else {
            continue;
        };
        if !clip.enabled {
            continue;
        }
        let end = clip.timeline_start_us + clip.timeline_duration_us;
        if let Some(slot) = spans.iter_mut().find(|(id, _, _)| id == &shot_id) {
            slot.1 = slot.1.min(clip.timeline_start_us);
            slot.2 = slot.2.max(end);
        } else {
            spans.push((shot_id, clip.timeline_start_us, end));
        }
    }
    spans
}

pub fn picture_timeline_end(episode: &Episode) -> i64 {
    episode
        .track(TrackKind::Picture)
        .map(|t| {
            t.clips
                .iter()
                .map(|c| c.timeline_start_us + c.timeline_duration_us)
                .max()
                .unwrap_or(0)
        })
        .unwrap_or(0)
}
