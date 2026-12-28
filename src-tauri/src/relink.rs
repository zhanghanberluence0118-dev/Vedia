use crate::model::{Asset, Project, Take};

pub const MIN_CLIP_US: i64 = 100_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClampRange {
    pub trim_in_us: i64,
    pub trim_out_us: i64,
    pub clamped: bool,
}

pub fn clamp_range(trim_in_us: i64, trim_out_us: i64, duration_us: i64) -> ClampRange {
    let duration = duration_us.max(0);
    let mut trim_in = trim_in_us.max(0);
    let mut trim_out = trim_out_us.max(trim_in);
    let mut clamped = false;

    if duration < MIN_CLIP_US {
        return ClampRange {
            trim_in_us: 0,
            trim_out_us: duration,
            clamped: trim_in != 0 || trim_out != duration,
        };
    }
    if trim_out > duration {
        trim_out = duration;
        clamped = true;
    }
    if trim_in >= trim_out {
        trim_in = (trim_out - MIN_CLIP_US).max(0);
        clamped = true;
    }
    if trim_out - trim_in < MIN_CLIP_US {
        trim_in = (trim_out - MIN_CLIP_US).max(0);
        if trim_out - trim_in < MIN_CLIP_US {
            trim_out = (trim_in + MIN_CLIP_US).min(duration);
        }
        clamped = true;
    }
    if trim_in != trim_in_us || trim_out != trim_out_us {
        clamped = true;
    }
    ClampRange {
        trim_in_us: trim_in,
        trim_out_us: trim_out,
        clamped,
    }
}

fn clamp_take(take: &mut Take, duration_us: i64) -> bool {
    let next = clamp_range(take.trim_in_us, take.trim_out_us, duration_us);
    take.trim_in_us = next.trim_in_us;
    take.trim_out_us = next.trim_out_us;
    next.clamped
}

/// Keep asset id, subtitle/dialogue and take metadata; clamp only when the replacement is shorter.
pub fn relink_asset(project: &mut Project, asset_id: &str, replacement: Asset) -> bool {
    let Some(index) = project.assets.iter().position(|asset| asset.id == asset_id) else {
        return false;
    };
    let mut next = replacement;
    next.id = asset_id.to_string();
    let duration = next.duration_us;
    project.assets[index] = next;
    let mut clamped = false;

    for episode in &mut project.episodes {
        clamped |= clamp_content(episode, asset_id, duration);
        for cut in &mut episode.cuts {
            if cut.bgm_clips.iter().any(|clip| clip.asset_id == asset_id)
                || cut.scenes.iter().any(|scene| {
                    scene.shots.iter().any(|shot| {
                        shot.picture_takes
                            .iter()
                            .chain(shot.voice_takes.iter())
                            .any(|take| take.asset_id == asset_id)
                    })
                })
            {
                for scene in &mut cut.scenes {
                    for shot in &mut scene.shots {
                        for take in shot
                            .picture_takes
                            .iter_mut()
                            .chain(shot.voice_takes.iter_mut())
                        {
                            if take.asset_id == asset_id {
                                clamped |= clamp_take(take, duration);
                            }
                        }
                    }
                }
                for clip in &mut cut.bgm_clips {
                    if clip.asset_id == asset_id {
                        let range = clamp_range(clip.trim_in_us, clip.trim_out_us, duration);
                        clip.trim_in_us = range.trim_in_us;
                        clip.trim_out_us = range.trim_out_us;
                        clamped |= range.clamped;
                    }
                }
            }
        }
    }
    clamped
}

fn clamp_content(episode: &mut crate::model::Episode, asset_id: &str, duration: i64) -> bool {
    let mut clamped = false;
    for scene in &mut episode.scenes {
        for shot in &mut scene.shots {
            for take in shot
                .picture_takes
                .iter_mut()
                .chain(shot.voice_takes.iter_mut())
            {
                if take.asset_id == asset_id {
                    clamped |= clamp_take(take, duration);
                }
            }
        }
    }
    for clip in &mut episode.bgm_clips {
        if clip.asset_id == asset_id {
            let range = clamp_range(clip.trim_in_us, clip.trim_out_us, duration);
            clip.trim_in_us = range.trim_in_us;
            clip.trim_out_us = range.trim_out_us;
            clamped |= range.clamped;
        }
    }
    clamped
}

pub fn sanitize_project_for_save(project: &mut Project) {
    project.schema_version = crate::model::SCHEMA_VERSION;
    for asset in &mut project.assets {
        if let Some(thumb) = &asset.thumbnail_path {
            if thumb.starts_with("data:") || thumb.starts_with("blob:") {
                asset.thumbnail_path = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AssetKind, TakeRating};
    use crate::timeutil::new_id;

    fn asset(id: &str, duration: i64) -> Asset {
        Asset {
            id: id.into(),
            source_path: format!("/tmp/{id}.mp4"),
            file_name: format!("{id}.mp4"),
            kind: AssetKind::Video,
            duration_us: duration,
            width: Some(320),
            height: Some(180),
            has_audio: false,
            thumbnail_path: Some("data:image/jpeg;base64,xxxx".into()),
            fps: Some("25/1".into()),
        }
    }

    #[test]
    fn relink_preserves_trim_subtitles_and_clamps_short_media() {
        let mut project = Project::new("测试", "9:16", "25/1");
        project.assets.push(asset("pic", 3_000_000));
        let shot = &mut project.episodes[0].scenes[0].shots[0];
        shot.dialogue_text = "保留字幕".into();
        shot.subtitle_enabled = true;
        let take = Take {
            id: new_id(),
            asset_id: "pic".into(),
            label: "v1".into(),
            trim_in_us: 400_000,
            trim_out_us: 2_400_000,
            volume: 0.8,
            rating: TakeRating::Starred,
            note: "眼神连贯".into(),
            created_at: "now".into(),
        };
        shot.active_picture_id = Some(take.id.clone());
        shot.picture_takes.push(take);

        let mut replacement = asset("new", 1_200_000);
        replacement.source_path = "/moved/pic.mp4".into();
        replacement.thumbnail_path = None;
        let clamped = relink_asset(&mut project, "pic", replacement);
        assert!(clamped);
        let shot = &project.episodes[0].scenes[0].shots[0];
        assert_eq!(shot.dialogue_text, "保留字幕");
        assert!(shot.subtitle_enabled);
        let take = &shot.picture_takes[0];
        assert_eq!(take.volume, 0.8);
        assert_eq!(take.note, "眼神连贯");
        assert_eq!(take.rating, TakeRating::Starred);
        assert_eq!(take.trim_in_us, 400_000);
        assert_eq!(take.trim_out_us, 1_200_000);
        assert_eq!(project.assets[0].id, "pic");
        assert_eq!(project.assets[0].source_path, "/moved/pic.mp4");
    }
}
