//! Master-bus finishing shared by export and mix analysis: dialogue ducking
//! and optional EBU loudness normalisation. Sample clocks stay untouched.
use crate::model::{AssembledShot, ProjectSettings};
use crate::timeutil::us_to_ffmpeg;

const ATTACK_US: i64 = 80_000;
const RELEASE_US: i64 = 200_000;

pub(super) fn voice_audible(shot: &AssembledShot) -> bool {
    shot.voice_take.as_ref().is_some_and(|take| {
        !take.muted
            && take.volume > 0.0
            && take.trim_out_us > take.trim_in_us
            && shot
                .voice_asset
                .as_ref()
                .is_some_and(|asset| asset.has_audio)
    })
}

pub(super) fn duck_windows(shots: &[AssembledShot]) -> Vec<(i64, i64)> {
    let mut windows: Vec<(i64, i64)> = Vec::new();
    for shot in shots {
        if !voice_audible(shot) {
            continue;
        }
        let start = shot.timeline_start_us;
        let end = start + shot.duration_us;
        if let Some((_, last_end)) = windows.last_mut() {
            if start <= *last_end + 1 {
                *last_end = (*last_end).max(end);
                continue;
            }
        }
        windows.push((start, end));
    }
    windows
}

/// Piecewise music gain. `t` is seconds from the current graph origin.
pub(super) fn duck_volume(windows: &[(i64, i64)], origin_us: i64, depth: f32) -> String {
    if windows.is_empty() {
        return "1".into();
    }
    let floor = (1.0 - depth).clamp(0.3, 0.8);
    let mut expr = "1".to_string();
    for &(start, end) in windows.iter().rev() {
        let attack_from = us_to_ffmpeg((start - ATTACK_US - origin_us).max(0));
        let hold_from = us_to_ffmpeg((start - origin_us).max(0));
        let hold_to = us_to_ffmpeg((end - origin_us).max(0));
        let release_to = us_to_ffmpeg((end + RELEASE_US - origin_us).max(0));
        expr = format!(
            "if(between(t,{attack_from},{hold_from}),1-(1-{floor})*(t-{attack_from})/0.08,if(between(t,{hold_from},{hold_to}),{floor},if(between(t,{hold_to},{release_to}),{floor}+(1-{floor})*(t-{hold_to})/0.2,{expr})))"
        );
    }
    expr
}

pub(super) fn loudnorm_filter(settings: &ProjectSettings, samples: i128) -> Option<String> {
    let target = settings.loudness_target()?;
    Some(format!(
        "loudnorm=I={target}:TP=-1.5:LRA=11,aresample={},atrim=end_sample={samples},asetpts=N/SR/TB",
        settings.audio_sample_rate
    ))
}

pub(super) fn half_frames(duration_us: i64, num: i64, den: i64) -> i64 {
    let frames = (i128::from(duration_us) * i128::from(num) + i128::from(den) * 500_000)
        / (i128::from(den) * 1_000_000);
    (frames / 2).max(1) as i64
}

pub(super) fn clamp_transition(
    kind: &str,
    duration_us: i64,
    outgoing_us: i64,
    incoming_us: i64,
) -> Option<(&str, i64)> {
    if kind != "dissolve" && kind != "fade_black" {
        return None;
    }
    let room = outgoing_us.min(incoming_us);
    if room < 200_000 {
        return None;
    }
    Some((kind, duration_us.clamp(200_000, 500_000).min(room)))
}
