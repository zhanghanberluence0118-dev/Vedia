//! Shared mix rules for preview-equivalent export: loudness, ducking, mute/solo.
use crate::model::{AssembledShot, AudioMix, Project};
use crate::timeutil::us_to_ffmpeg;

pub fn db_to_linear(db: f32) -> f32 {
    if !db.is_finite() {
        1.0
    } else {
        10f32.powf(db / 20.0)
    }
}

pub fn loudnorm_filter(target_lufs: f32) -> String {
    let target = if target_lufs.is_finite() {
        target_lufs.clamp(-24.0, -9.0)
    } else {
        -16.0
    };
    format!("loudnorm=I={target:.1}:TP=-1.5:LRA=11")
}

/// Timeline ranges where an audible voice clip is present.
pub fn voice_intervals(project: &Project, shots: &[AssembledShot]) -> Vec<(i64, i64)> {
    let Some(ep) = project.active_episode() else {
        return Vec::new();
    };
    if !ep.audio_mix.track_audible(&ep.audio_mix.voice) {
        return Vec::new();
    }
    let mut ranges = Vec::new();
    for shot in shots {
        let Some(take) = &shot.voice_take else {
            continue;
        };
        if take.volume <= 0.001 {
            continue;
        }
        let dur = (take.trim_out_us - take.trim_in_us)
            .max(0)
            .min(shot.duration_us);
        if dur <= 0 {
            continue;
        }
        ranges.push((shot.timeline_start_us, shot.timeline_start_us + dur));
    }
    merge_intervals(ranges)
}

fn merge_intervals(mut ranges: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    ranges.sort_by_key(|r| r.0);
    let mut out: Vec<(i64, i64)> = Vec::new();
    for (start, end) in ranges {
        if let Some(last) = out.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        out.push((start, end));
    }
    out
}

pub fn duck_gain_at(mix: &AudioMix, intervals: &[(i64, i64)], time_us: i64) -> f32 {
    if !mix.bgm_ducking_enabled {
        return 1.0;
    }
    if intervals
        .iter()
        .any(|(start, end)| time_us >= *start && time_us < *end)
    {
        db_to_linear(mix.bgm_ducking_db)
    } else {
        1.0
    }
}

/// Time-varying gain applied after `adelay`, so `t` is episode time.
pub fn duck_volume_filter(mix: &AudioMix, intervals: &[(i64, i64)]) -> Option<String> {
    if !mix.bgm_ducking_enabled || intervals.is_empty() {
        return None;
    }
    let ducked = db_to_linear(mix.bgm_ducking_db);
    let membership = intervals
        .iter()
        .map(|(start, end)| format!("between(t,{},{})", us_to_ffmpeg(*start), us_to_ffmpeg(*end)))
        .collect::<Vec<_>>()
        .join("+");
    Some(format!(
        "volume='if(gt({membership},0),{ducked:.4},1)':eval=frame"
    ))
}

pub fn voice_processing_filters(mix: &AudioMix, volume: f32) -> String {
    let mut parts = vec![format!("volume={volume:.3}")];
    if mix.voice_loudness_enabled {
        parts.push(loudnorm_filter(mix.voice_loudness_target_lufs));
    }
    parts.join(",")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AudioMix, TrackMix};

    #[test]
    fn mute_wins_over_solo_and_solo_isolates_tracks() {
        let mut mix = AudioMix::default();
        assert!(mix.track_audible(&mix.voice));
        mix.voice.solo = true;
        assert!(mix.track_audible(&mix.voice));
        assert!(!mix.track_audible(&mix.bgm));
        mix.voice.muted = true;
        assert!(!mix.track_audible(&mix.voice));
        mix.bgm.solo = true;
        mix.bgm.muted = false;
        assert!(mix.track_audible(&mix.bgm));
        mix.picture = TrackMix {
            muted: true,
            solo: true,
        };
        assert!(!mix.track_audible(&mix.picture));
    }

    #[test]
    fn ducking_and_loudness_filters_follow_mix_settings() {
        let mut mix = AudioMix::default();
        assert!(duck_volume_filter(&mix, &[(0, 1_000_000)]).is_none());
        mix.bgm_ducking_enabled = true;
        mix.bgm_ducking_db = -12.0;
        let filter = duck_volume_filter(&mix, &[(500_000, 1_500_000)]).unwrap();
        assert!(filter.contains("between(t,0.500000,1.500000)"));
        assert!(filter.contains("eval=frame"));
        mix.voice_loudness_enabled = true;
        mix.voice_loudness_target_lufs = -14.0;
        let voice = voice_processing_filters(&mix, 1.0);
        assert!(voice.contains("loudnorm=I=-14.0"));
        mix.voice_loudness_enabled = false;
        assert!(!voice_processing_filters(&mix, 0.8).contains("loudnorm"));
    }
}
