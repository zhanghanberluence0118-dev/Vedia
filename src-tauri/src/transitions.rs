//! Shot-to-shot transitions and the output timeline they produce.
use crate::model::{
    AssembledShot, Scene, ShotTransition, TransitionKind, MIN_SHOT_REMAIN_US, MIN_TRANSITION_US,
};

pub fn overlap_us(transition: &ShotTransition) -> i64 {
    transition.overlap_us()
}

pub fn fade_us(transition: &ShotTransition) -> i64 {
    if transition.kind == TransitionKind::FadeBlack && transition.duration_us > 0 {
        transition.duration_us
    } else {
        0
    }
}

/// Place assembled shots on the output timeline. Crossfades overlap adjacent
/// shots and shorten the episode; hard cuts and fades to black keep sequential
/// starts so picture and audio stay aligned with the same clock.
pub fn place_on_timeline(shots: &mut [AssembledShot]) {
    let mut cursor = 0i64;
    for i in 0..shots.len() {
        shots[i].timeline_start_us = cursor;
        let overlap = if i + 1 < shots.len() {
            clamp_pair(
                &shots[i].transition_out,
                shots[i].duration_us,
                shots[i + 1].duration_us,
            )
            .overlap_us()
        } else {
            0
        };
        cursor += shots[i].duration_us - overlap;
    }
}

pub fn timeline_duration(shots: &[AssembledShot]) -> i64 {
    shots
        .last()
        .map(|shot| shot.timeline_start_us + shot.duration_us)
        .unwrap_or(0)
}

pub fn clamp_pair(transition: &ShotTransition, left_us: i64, right_us: i64) -> ShotTransition {
    if transition.kind == TransitionKind::None {
        return ShotTransition::default();
    }
    let budget = left_us.min(right_us) - MIN_SHOT_REMAIN_US;
    if budget < MIN_TRANSITION_US {
        return ShotTransition::default();
    }
    ShotTransition {
        kind: transition.kind,
        duration_us: transition.duration_us.clamp(MIN_TRANSITION_US, budget),
    }
}

pub fn clamp_scene_transitions(scenes: &mut [Scene]) {
    let mut shots: Vec<&mut crate::model::Shot> =
        scenes.iter_mut().flat_map(|scene| scene.shots.iter_mut()).collect();
    if shots.is_empty() {
        return;
    }
    let last = shots.len() - 1;
    shots[last].transition_out = ShotTransition::default();
    let durations: Vec<i64> = shots
        .iter()
        .map(|shot| shot_duration_hint(shot))
        .collect();
    for i in 0..last {
        shots[i].transition_out =
            clamp_pair(&shots[i].transition_out, durations[i], durations[i + 1]);
    }
    // A middle shot cannot spend more than its length on incoming + outgoing overlaps.
    for i in 1..last {
        let incoming = shots[i - 1].transition_out.overlap_us();
        let outgoing = shots[i].transition_out.overlap_us();
        let budget = durations[i] - MIN_SHOT_REMAIN_US;
        if incoming + outgoing > budget {
            let allowed = (budget - incoming).max(0);
            if allowed < MIN_TRANSITION_US {
                shots[i].transition_out = ShotTransition::default();
            } else if shots[i].transition_out.kind == TransitionKind::Crossfade {
                shots[i].transition_out.duration_us = allowed.min(shots[i].transition_out.duration_us);
            }
        }
        let fade_in = fade_us(&shots[i - 1].transition_out);
        let fade_out = fade_us(&shots[i].transition_out);
        if fade_in + fade_out > durations[i] - MIN_SHOT_REMAIN_US {
            let allowed = (durations[i] - MIN_SHOT_REMAIN_US - fade_in).max(0);
            if allowed < MIN_TRANSITION_US {
                shots[i].transition_out = ShotTransition::default();
            } else if shots[i].transition_out.kind == TransitionKind::FadeBlack {
                shots[i].transition_out.duration_us =
                    allowed.min(shots[i].transition_out.duration_us);
            }
        }
    }
}

fn shot_duration_hint(shot: &crate::model::Shot) -> i64 {
    let pic = shot
        .active_picture_id
        .as_deref()
        .and_then(|id| shot.picture_takes.iter().find(|t| t.id == id))
        .map(|t| (t.trim_out_us - t.trim_in_us).max(100_000));
    let voice = shot
        .active_voice_id
        .as_deref()
        .and_then(|id| shot.voice_takes.iter().find(|t| t.id == id))
        .map(|t| (t.trim_out_us - t.trim_in_us).max(100_000));
    match (pic, voice) {
        (Some(p), _) => p,
        (None, Some(v)) => v,
        (None, None) => shot.fallback_duration_us.max(500_000),
    }
}

pub fn max_duration_us(kind: TransitionKind, left_us: i64, right_us: i64) -> i64 {
    if kind == TransitionKind::None {
        return 0;
    }
    (left_us.min(right_us) - MIN_SHOT_REMAIN_US).max(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AssembledShot, ShotTransition, TransitionKind};

    fn shot(duration: i64, kind: TransitionKind, fade: i64) -> AssembledShot {
        AssembledShot {
            shot_id: String::new(),
            scene_number: 1,
            shot_number: 1,
            title: String::new(),
            dialogue_text: String::new(),
            subtitle_enabled: false,
            timeline_start_us: 0,
            duration_us: duration,
            picture_take: None,
            picture_asset: None,
            voice_take: None,
            voice_asset: None,
            transition_out: ShotTransition {
                kind,
                duration_us: fade,
            },
        }
    }

    #[test]
    fn crossfade_overlaps_and_shortens_total() {
        let mut shots = vec![
            shot(2_000_000, TransitionKind::Crossfade, 500_000),
            shot(2_000_000, TransitionKind::None, 500_000),
        ];
        place_on_timeline(&mut shots);
        assert_eq!(shots[1].timeline_start_us, 1_500_000);
        assert_eq!(timeline_duration(&shots), 3_500_000);
    }

    #[test]
    fn fade_black_keeps_hard_cut_clock() {
        let mut shots = vec![
            shot(2_000_000, TransitionKind::FadeBlack, 400_000),
            shot(2_000_000, TransitionKind::None, 0),
        ];
        place_on_timeline(&mut shots);
        assert_eq!(shots[1].timeline_start_us, 2_000_000);
        assert_eq!(timeline_duration(&shots), 4_000_000);
    }

    #[test]
    fn oversized_transition_is_clamped_or_dropped() {
        let clamped = clamp_pair(
            &ShotTransition {
                kind: TransitionKind::Crossfade,
                duration_us: 5_000_000,
            },
            1_000_000,
            800_000,
        );
        assert_eq!(clamped.duration_us, 700_000);
        let dropped = clamp_pair(
            &ShotTransition {
                kind: TransitionKind::Crossfade,
                duration_us: 400_000,
            },
            150_000,
            150_000,
        );
        assert_eq!(dropped.kind, TransitionKind::None);
    }
}
