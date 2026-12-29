//! Both editable formats reference the selected sources directly. Validate
//! only that edit, including disabled voice clips kept for later mixing.
//! An invalid selection must never silently become an intentional gap.
use crate::{
    error::VediaError,
    model::{AssembledShot, Asset, AssetKind, Episode, Project},
};
use std::collections::HashMap;

fn usable(asset: &Asset, sound: bool, start: i64, end: i64, gain: f32) -> bool {
    if start < 0
        || end <= start
        || !gain.is_finite()
        || gain < 0.0
        || asset.source_path.trim().is_empty()
        || asset.source_path.contains('\0')
    {
        return false;
    }
    if sound {
        asset.has_audio && asset.kind != AssetKind::Image && end <= asset.duration_us
    } else {
        asset.kind == AssetKind::Image
            || (asset.kind == AssetKind::Video && end <= asset.duration_us)
    }
}

pub(crate) fn timeline(project: &Project, ep: &Episode) -> Result<Vec<AssembledShot>, VediaError> {
    let episode = if ep.title.trim().is_empty() {
        format!("第 {} 集", ep.number)
    } else {
        ep.title.clone()
    };
    let mut total = 0i64;
    let mut still_ends = HashMap::new();
    let too_long = || VediaError::new("invalid_duration", "本集时长超出可导出范围。");
    for scene in &ep.scenes {
        for shot in &scene.shots {
            let position = || {
                format!(
                    "「{episode}」第 {} 场第 {} 镜「{}」",
                    scene.number, shot.number, shot.title
                )
            };
            let mut length = None;
            for (active, takes, sound) in [
                (&shot.active_picture_id, &shot.picture_takes, false),
                (&shot.active_voice_id, &shot.voice_takes, true),
            ] {
                let Some(id) = active else { continue };
                let kind = if sound { "配音" } else { "画面" };
                let take = takes.iter().find(|take| take.id == *id).ok_or_else(|| {
                    VediaError::new(
                        "invalid_clip",
                        format!("{}未找到选用的{kind}，请重新选择版本。", position()),
                    )
                })?;
                let asset = project
                    .asset(&take.asset_id)
                    .filter(|asset| {
                        usable(asset, sound, take.trim_in_us, take.trim_out_us, take.volume)
                    })
                    .ok_or_else(|| {
                        VediaError::new(
                            "invalid_clip",
                            format!(
                                "{}的{kind}「{}」无效，请检查原片、音量和入出点。",
                                position(),
                                take.label
                            ),
                        )
                    })?;
                let span = take.trim_out_us - take.trim_in_us;
                if !sound && asset.kind == AssetKind::Video && span < 100_000 {
                    // The renderer can hold the final frame for the minimum
                    // shot length. A 1x source reference would reveal frames
                    // beyond the out-point or run past the end of the file.
                    return Err(VediaError::new(
                        "short_video_take",
                        format!("{}的画面「{}」不足 0.1 秒。请延长选段或更换版本。要保留末帧停留，请导出 MP4。", position(), take.label),
                    ));
                }
                let span = span.max(100_000);
                if asset.kind == AssetKind::Image {
                    // A still has no media end. A shared resource must cover
                    // every hold, including a later, longer use of this photo.
                    let end = take.trim_in_us.checked_add(span).ok_or_else(too_long)?;
                    let longest = still_ends
                        .entry(asset.id.as_str())
                        .or_insert(asset.duration_us);
                    *longest = end.max(*longest);
                }
                length.get_or_insert(span);
            }
            // Check before assembly so a corrupt external project cannot
            // overflow the cursor or turn a negative trim into a long clip.
            total = total
                .checked_add(length.unwrap_or_else(|| shot.fallback_duration_us.max(500_000)))
                .ok_or_else(too_long)?;
        }
    }
    for cue in &ep.bgm_clips {
        if cue.muted || cue.timeline_start_us >= total {
            continue;
        }
        if cue.timeline_start_us < 0
            || !project.asset(&cue.asset_id).is_some_and(|asset| {
                usable(asset, true, cue.trim_in_us, cue.trim_out_us, cue.volume)
            })
        {
            return Err(VediaError::new(
                "invalid_clip",
                format!(
                    "「{episode}」的配乐「{}」无效，请检查原片、音量和入出点。",
                    cue.label
                ),
            ));
        }
    }
    let mut shots = project.assemble_active_episode();
    for asset in shots.iter_mut().filter_map(|s| s.picture_asset.as_mut()) {
        if let Some(&end) = still_ends.get(asset.id.as_str()) {
            asset.duration_us = end;
        }
    }
    Ok(shots)
}
