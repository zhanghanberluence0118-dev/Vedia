//! Real stereo sources measured before any AAC quantization.
use std::{fs, path::PathBuf, process::Command, sync::atomic::AtomicBool};
use vedia_lib::{
    media::{analyze_mix, probe_asset_metadata, resolve_binary, RenderRange},
    model::{Asset, BgmClip, Project, Take, TakeRating},
    timeutil::new_id,
};

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("Vedia 混音 {}", new_id()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn track(&self, sample: impl Fn(usize) -> [f32; 2]) -> Asset {
        let raw = self.0.join("原始.pcm");
        let stereo = self.0.join("左右.wav");
        let pcm: Vec<_> = (0..48_000)
            .flat_map(sample)
            .flat_map(f32::to_le_bytes)
            .collect();
        fs::write(&raw, pcm).unwrap();
        assert!(Command::new(resolve_binary("ffmpeg").unwrap())
            .args(["-nostdin", "-v", "error", "-f", "f32le", "-ac", "2", "-ar", "48000", "-i"])
            .arg(raw)
            .args(["-c:a", "pcm_s16le"])
            .arg(&stereo)
            .status()
            .unwrap()
            .success());
        probe_asset_metadata(&stereo).unwrap()
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn project(asset: Asset) -> Project {
    let mut project = Project::new("声道峰值", "16:9", "30000/1001");
    let voice = Take {
        id: new_id(),
        asset_id: asset.id.clone(),
        label: "旁白".into(),
        trim_in_us: 0,
        trim_out_us: asset.duration_us,
        volume: 2.0,
        muted: false,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: String::new(),
        origin: None,
    };
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    shot.active_voice_id = Some(voice.id.clone());
    shot.voice_takes.push(voice);
    project.assets.push(asset);
    project
}

fn interval(start_us: i64, end_us: i64) -> Option<RenderRange> {
    Some(RenderRange { start_us, end_us })
}

#[test]
fn exact_full_scale_is_not_over_and_two_clipped_channels_count_once() {
    let temp = Temp::new();
    let source = temp.track(|i| match i {
        12_000 => [0.5, -0.5],
        12_001 => [-0.75, 0.625],
        12_002 => [0.75, -0.5],
        24_000 | 24_001 => [0.0, -0.875],
        _ => [0.0, 0.0],
    });
    let project = project(source);
    let before = serde_json::to_vec(&project).unwrap();
    let cancel = AtomicBool::new(false);
    // Marks between sample instants must not move the peak on the project clock.
    for (range, samples) in [(None, 48_000), (interval(125_011, 750_017), 30_000)] {
        let result = analyze_mix(&project, range, &cancel).unwrap();
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            serde_json::json!({
                "left":1.5,"right":1.75,"peakUs":500_000,"firstOverUs":250_021,
                "overSamples":4,"samples":samples,"sampleRate":48_000
            })
        );
    }
    // Even a subframe selection is meaningful to the audio clock.
    let three = analyze_mix(&project, interval(250_000, 250_062), &cancel).unwrap();
    assert_eq!(three.samples, 3);
    assert_eq!(three.over_samples, 2);
    assert_eq!(three.peak_us, 250_021);
    let silence = analyze_mix(&project, interval(55_329, 100_000), &cancel).unwrap();
    assert_eq!((silence.left, silence.right), (0.0, 0.0));
    assert_eq!(silence.peak_us, 55_329);
    assert_eq!(silence.first_over_us, None);
    assert_eq!(serde_json::to_vec(&project).unwrap(), before);
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 2);
}

#[test]
fn overlapping_music_preserves_absolute_fades_across_dialogue_batches() {
    let temp = Temp::new();
    let mut project = project(temp.track(|_| [0.5, -0.25]));
    let episode = &mut project.episodes[0];
    let shots = &mut episode.scenes[0].shots;
    let mut shot = shots.remove(0);
    shot.voice_takes[0].volume = 1.0;
    shot.voice_takes[0].trim_out_us = 100_000;
    for _ in 0..18 {
        shot.id = new_id();
        shots.push(shot.clone());
    }
    for _ in 0..17 {
        episode.bgm_clips.push(BgmClip {
            id: new_id(),
            asset_id: project.assets[0].id.clone(),
            label: "重叠音乐".into(),
            timeline_start_us: 0,
            trim_in_us: 0,
            trim_out_us: 1_000_000,
            volume: 0.125,
            muted: false,
            fade_in_us: 250_000,
            fade_out_us: 250_000,
        });
    }
    let cancel = AtomicBool::new(false);
    let all = analyze_mix(&project, None, &cancel).unwrap();
    assert_eq!(all.samples, 86_400);
    assert_eq!((all.left, all.right), (1.5625, 0.78125));
    assert!((249_980..=250_021).contains(&all.peak_us));
    // At 8/17 of the 250 ms ramp, the sum first reaches unity.
    assert!(all.first_over_us.unwrap().abs_diff(117_647) <= 22);
    let plateau = analyze_mix(&project, interval(400_013, 635_559), &cancel).unwrap();
    assert_eq!(plateau.samples, 11_306);
    assert_eq!(plateau.over_samples, plateau.samples);
    assert_eq!((plateau.left, plateau.right), (all.left, all.right));
    assert_eq!(plateau.first_over_us, Some(400_021));
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 2);
}

#[test]
fn empty_muted_outside_and_cancelled_checks_do_not_require_an_encoder() {
    let mut project = Project::new("静音", "16:9", "25");
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    shot.fallback_duration_us = 61_000_000;
    let cancel = AtomicBool::new(false);
    let error = |range| analyze_mix(&project, range, &cancel).unwrap_err().code;
    assert_eq!(error(None), "mix_too_long");
    assert_eq!(error(interval(0, 60_000_000)), "mix_no_audio");
    assert_eq!(error(interval(0, 60_000_001)), "mix_too_long");
    assert_eq!(error(interval(2_000, 2_000)), "bad_range");
    assert_eq!(error(interval(0, 1)), "bad_range");
    assert_eq!(error(interval(60_000_000, 62_000_000)), "bad_range");
    for volume in [0.0, 1.0] {
        let mut project = project.clone();
        project.episodes[0].bgm_clips.push(BgmClip {
            id: new_id(),
            asset_id: "offline".into(),
            label: "片尾".into(),
            timeline_start_us: 100_000,
            trim_in_us: 0,
            trim_out_us: 500_000,
            volume,
            muted: volume > 0.0,
            fade_in_us: 0,
            fade_out_us: 0,
        });
        assert_eq!(
            analyze_mix(&project, interval(0, 1_000_000), &cancel)
                .unwrap_err()
                .code,
            "mix_no_audio"
        );
    }
    cancel.store(true, std::sync::atomic::Ordering::Release);
    assert_eq!(error(None), "cancelled");
}

#[test]
fn original_sound_and_trimmed_voice_share_the_project_clock() {
    let temp = Temp::new();
    let voice = temp.track(|_| [0.5, -0.25]);
    let path = temp.0.join("同期声.mov");
    assert!(Command::new(resolve_binary("ffmpeg").unwrap())
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=s=120x80:d=1:r=25",
            "-i"
        ])
        .arg(&voice.source_path)
        .args(["-c:v", "mpeg4", "-threads:v", "1", "-c:a", "copy"])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let video = probe_asset_metadata(&path).unwrap();
    let mut project = project(voice);
    let shot = &mut project.episodes[0].scenes[0].shots[0];
    let mut original = shot.voice_takes[0].clone();
    original.id = new_id();
    original.asset_id = video.id.clone();
    original.volume = 0.5;
    shot.voice_takes[0].trim_out_us = 400_000;
    shot.active_picture_id = Some(original.id.clone());
    shot.picture_takes.push(original);
    project.assets.push(video);
    let cancel = AtomicBool::new(false);
    let mixed = analyze_mix(&project, None, &cancel).unwrap();
    assert_eq!((mixed.left, mixed.right), (1.25, 0.625));
    assert_eq!(mixed.first_over_us, Some(0));
    assert_eq!(mixed.over_samples, 19_200);
    assert_eq!(mixed.samples, 48_000);

    fs::remove_file(path).unwrap();
    assert_eq!(
        analyze_mix(&project, None, &cancel).unwrap_err().code,
        "missing_file"
    );
    project.episodes[0].scenes[0].shots[0].picture_takes[0].muted = true;
    let voice = analyze_mix(&project, None, &cancel).unwrap();
    assert_eq!((voice.left, voice.right), (1.0, 0.5));
    assert_eq!(voice.over_samples, 0);
    assert_eq!(
        analyze_mix(&project, interval(500_000, 750_000), &cancel)
            .unwrap_err()
            .code,
        "mix_no_audio"
    );
}
