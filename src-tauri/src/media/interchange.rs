//! Both editable formats reference the selected sources directly. Validate
//! only that edit, including disabled voice clips kept for later mixing.
//! An invalid selection must never silently become an intentional gap.
pub(crate) use super::delivery::Target as DocumentTarget;
use crate::{
    error::VediaError,
    model::{Asset, AssetKind, BgmClip, Episode, Project, Take},
};
use std::collections::HashMap;

// A single borrowed view serves both exporters. A through-edit keeps the
// identity of each selected take without copying the source path or notes.
#[derive(Clone, Copy)]
pub(crate) struct Selection<'a> {
    pub take: &'a Take,
    pub asset: &'a Asset,
    pub source_duration_us: i64,
}

pub(crate) struct Clip<'a> {
    pub title: &'a str,
    pub subtitle: Option<&'a str>,
    pub picture: Option<Selection<'a>>,
    pub voice: Option<Selection<'a>>,
    pub timeline_start_us: i64,
    pub duration_us: i64,
}

pub(crate) struct Music<'a> {
    pub index: usize,
    pub clip: &'a BgmClip,
    pub asset: &'a Asset,
    pub duration_us: i64,
}

pub(crate) struct Timeline<'a> {
    pub shots: Vec<Clip<'a>>,
    pub music: Vec<Music<'a>>,
    pub duration_us: i64,
}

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

pub(crate) fn timeline<'a>(
    project: &'a Project,
    ep: &'a Episode,
) -> Result<Timeline<'a>, VediaError> {
    let episode = if ep.title.trim().is_empty() {
        format!("第 {} 集", ep.number)
    } else {
        ep.title.clone()
    };
    // Match Project::asset, including the first match in legacy documents.
    let mut sources = HashMap::with_capacity(project.assets.len());
    for asset in &project.assets {
        sources.entry(asset.id.as_str()).or_insert(asset);
    }
    let mut shots = Vec::new();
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
            let select = |active: Option<&str>, takes: &'a [Take], sound: bool| {
                let Some(id) = active else { return Ok(None) };
                let kind = if sound { "配音" } else { "画面" };
                let take = takes.iter().find(|take| take.id == id).ok_or_else(|| {
                    VediaError::new(
                        "invalid_clip",
                        format!("{}未找到选用的{kind}，请重新选择版本。", position()),
                    )
                })?;
                let asset = sources
                    .get(take.asset_id.as_str())
                    .copied()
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
                if !sound
                    && asset.kind == AssetKind::Video
                    && take.trim_out_us - take.trim_in_us < 100_000
                {
                    // The renderer can hold the final frame for the minimum
                    // shot length. A 1x source reference would reveal frames
                    // beyond the out-point or run past the end of the file.
                    return Err(VediaError::new(
                        "short_video_take",
                        format!("{}的画面「{}」不足 0.1 秒。请延长选段或更换版本。要保留末帧停留，请导出 MP4。", position(), take.label),
                    ));
                }
                Ok(Some(Selection {
                    take,
                    asset,
                    source_duration_us: asset.duration_us,
                }))
            };
            let picture = select(
                shot.active_picture_id.as_deref(),
                &shot.picture_takes,
                false,
            )?;
            let voice = select(shot.active_voice_id.as_deref(), &shot.voice_takes, true)?;
            // Apply the same picture-first clock as Project::assemble_episode_range.
            let duration_us = picture
                .or(voice)
                .map(|s| (s.take.trim_out_us - s.take.trim_in_us).max(100_000))
                .unwrap_or_else(|| shot.fallback_duration_us.max(500_000));
            if let Some(still) = picture.filter(|s| s.asset.kind == AssetKind::Image) {
                // A shared resource must cover every hold, including a later,
                // longer use of the photo. Leave the original asset untouched.
                let end = still
                    .take
                    .trim_in_us
                    .checked_add(duration_us)
                    .ok_or_else(too_long)?;
                let longest = still_ends
                    .entry(still.asset.id.as_str())
                    .or_insert(still.asset.duration_us);
                *longest = end.max(*longest);
            }
            let text = shot.dialogue_text.trim();
            shots.push(Clip {
                title: &shot.title,
                subtitle: (shot.subtitle_enabled && !text.is_empty()).then_some(text),
                timeline_start_us: total,
                duration_us,
                picture,
                voice,
            });
            total = total.checked_add(duration_us).ok_or_else(too_long)?;
        }
    }
    let mut music = Vec::new();
    for (index, clip) in ep.bgm_clips.iter().enumerate() {
        if clip.muted || clip.timeline_start_us >= total {
            continue;
        }
        let asset = sources
            .get(clip.asset_id.as_str())
            .copied()
            .filter(|asset| {
                clip.timeline_start_us >= 0
                    && usable(asset, true, clip.trim_in_us, clip.trim_out_us, clip.volume)
            })
            .ok_or_else(|| {
                VediaError::new(
                    "invalid_clip",
                    format!(
                        "「{episode}」的配乐「{}」无效，请检查原片、音量和入出点。",
                        clip.label
                    ),
                )
            })?;
        music.push(Music {
            index,
            clip,
            asset,
            duration_us: clip.duration_us(total),
        });
    }
    if !still_ends.is_empty() {
        for picture in shots.iter_mut().filter_map(|shot| shot.picture.as_mut()) {
            if let Some(&end) = still_ends.get(picture.asset.id.as_str()) {
                picture.source_duration_us = end;
            }
        }
    }
    Ok(Timeline {
        shots,
        music,
        duration_us: total,
    })
}
