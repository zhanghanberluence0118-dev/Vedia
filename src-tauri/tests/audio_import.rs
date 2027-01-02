//! Native import must follow the first playable audio stream, not the
//! longest track in the container or an estimate from the first packets.
use std::{
    fs,
    io::Cursor,
    path::{Path, PathBuf},
    process::Command,
};
use vedia_lib::{
    media::{export_mp4, probe_asset, probe_asset_metadata, resolve_binary},
    model::{Asset, Project, Take, TakeRating},
    project_io::{load_project_file, save_project_file},
    timeutil::{new_id, now_iso},
};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("音轨 时长 {}", new_id()));
        fs::create_dir(&root).unwrap();
        Self(root)
    }

    fn probe(&self, source: &Path) -> Asset {
        probe_asset(source, &self.0.join("缓存")).unwrap()
    }

    fn encode(&self, name: &str, args: &[&str]) -> PathBuf {
        let path = self.0.join(name);
        assert!(ffmpeg().args(args).arg(&path).status().unwrap().success());
        path
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn ffmpeg() -> Command {
    let mut cmd = Command::new(resolve_binary("ffmpeg").unwrap());
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-threads",
        "1",
        "-filter_threads",
        "1",
    ]);
    cmd
}

fn decoded(source: &Path) -> Vec<i16> {
    let output = ffmpeg()
        .arg("-i")
        .arg(source)
        .args([
            "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{:?}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
        .stdout
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(i16::from_le_bytes)
        .collect()
}

fn duration(path: &Path) -> i64 {
    (decoded(path).len() as i64 * 1_000_000 + 24_000) / 48_000
}

fn same_metadata(asset: &Asset, check: &Asset) {
    assert!(check.thumbnail_path.is_none());
    assert_eq!(check.source_path, asset.source_path);
    assert_eq!(check.file_name, asset.file_name);
    assert_eq!(check.kind, asset.kind);
    assert_eq!(check.duration_us, asset.duration_us);
    assert_eq!(check.width, asset.width);
    assert_eq!(check.height, asset.height);
    assert_eq!(check.has_audio, asset.has_audio);
}

fn wave(asset: &Asset) -> Vec<usize> {
    let path = asset.thumbnail_path.as_ref().expect("audio waveform");
    let mut reader = png::Decoder::new(Cursor::new(fs::read(path).unwrap()))
        .read_info()
        .unwrap();
    assert_eq!(reader.info().size(), (1600, 64));
    assert_eq!(reader.info().color_type, png::ColorType::GrayscaleAlpha);
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    reader.next_frame(&mut pixels).unwrap();
    (0..1600)
        .map(|x| {
            pixels
                .chunks(3200)
                .filter(|row| row[2 * x + 1] != 0)
                .count()
        })
        .collect()
}

#[test]
fn primary_m4a_track_uses_its_edit_clock_and_waveform_while_video_keeps_container_time() {
    let root = Temp::new();
    // The longer second track has signal; the primary is silent. An AAC
    // decoder will output padding beyond the exact edit-list end.
    let audio = root.encode(
        "双轨.m4a",
        &[
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo:d=1.125",
            "-f",
            "lavfi",
            "-i",
            "sine=f=450:d=4:r=48000",
            "-map",
            "0:a:0",
            "-map",
            "1:a:0",
            "-c:a",
            "aac",
        ],
    );
    let primary = root.probe(&audio);
    assert_eq!(primary.duration_us, 1_125_000);
    assert!(wave(&primary).iter().all(|&height| height == 2));
    // A previous project with a longer historical duration still loads
    // and saves that exact duration, even after importing the source anew.
    let mut legacy = Project::new("历史工程", "16:9", "25");
    legacy.assets.push(primary);
    legacy.assets[0].duration_us = 4_000_000;
    let path = root.0.join("旧工程.vedia.json");
    save_project_file(&path, &mut legacy).unwrap();
    assert_eq!(
        load_project_file(&path).unwrap().assets[0].duration_us,
        4_000_000
    );

    let video = root.encode(
        "尾声.mp4",
        &[
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=160x90:r=25:d=0.5",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo:d=2",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
        ],
    );
    let asset = root.probe(&video);
    assert_eq!(asset.duration_us, 2_000_000);
    assert!(asset.has_audio);
    assert_eq!((asset.width, asset.height), (Some(160), Some(90)));
}

#[test]
fn short_pcm_and_lossless_sources_render_even_below_one_sample_per_column() {
    let root = Temp::new();
    for (name, codec) in [("短句.wav", "pcm_s16le"), ("短句.flac", "flac")] {
        let path = root.encode(
            name,
            &[
                "-f",
                "lavfi",
                "-i",
                "sine=f=300:d=0.125:r=48000",
                "-c:a",
                codec,
            ],
        );
        let asset = root.probe(&path);
        assert_eq!(asset.duration_us, 125_000);
        assert!(wave(&asset).iter().any(|&h| h > 10));
    }
    // A failed cache write must not reject a valid source or overwrite it.
    let original = root.0.join("短句.wav");
    let before = fs::read(&original).unwrap();
    let without_cache = probe_asset(&original, &original).unwrap();
    assert!(without_cache.thumbnail_path.is_none());
    assert_eq!(without_cache.duration_us, 125_000);
    assert_eq!(fs::read(original).unwrap(), before);
}

#[test]
fn opus_and_raw_aac_use_the_samples_that_reach_the_renderer() {
    let root = Temp::new();
    for (name, codec) in [("压缩.opus", "opus"), ("裸音频.aac", "aac")] {
        // Built-in FFmpeg encoders only. No external codec library required.
        let path = root.encode(
            name,
            &[
                "-f",
                "lavfi",
                "-i",
                "sine=f=335:r=48000:d=1.125",
                "-ac",
                "2",
                "-c:a",
                codec,
                "-strict",
                "experimental",
            ],
        );
        let cold = probe_asset_metadata(&path).unwrap();
        let asset = root.probe(&path);
        same_metadata(&asset, &cold);
        same_metadata(&asset, &probe_asset_metadata(&path).unwrap());
        assert_eq!(asset.duration_us, duration(&path), "{name}");
        assert!(wave(&asset).iter().any(|&h| h > 10));
    }
}

#[test]
fn folder_confirmation_keeps_only_the_imported_thumbnails_and_checks_current_files() {
    let root = Temp::new();
    let video = root.encode(
        "横屏.mov",
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x180:r=25:d=0.4",
            "-c:v",
            "mpeg4",
        ],
    );
    let image = root.encode(
        "静帧.png",
        &[
            "-f",
            "lavfi",
            "-i",
            "color=blue:s=96x128",
            "-frames:v",
            "1",
            "-c:v",
            "png",
        ],
    );
    let silent = |name: &str, rate: u32| {
        root.encode(
            name,
            &[
                "-f",
                "lavfi",
                "-i",
                &format!("anullsrc=r={rate}:cl=mono"),
                "-t",
                &(96_000 / rate).to_string(),
                "-c:a",
                "aac",
            ],
        )
    };
    let audio = silent("台词.aac", 48_000);
    let media = [&video, &image, &audio];
    let initial = media.map(|path| root.probe(path));
    let cache = root.0.join("缓存");
    let entries = || fs::read_dir(&cache).unwrap().count();
    assert_eq!(entries(), 2);
    for (path, asset) in media.into_iter().zip(initial.iter()) {
        same_metadata(asset, &probe_asset_metadata(path).unwrap());
    }
    assert_eq!(entries(), 2);

    // Replacing the same file with the same number of AAC blocks at a
    // lower sample rate must not reuse the previous track's duration.
    let replacement = silent("重新录音.aac", 24_000);
    let modified = audio.metadata().unwrap().modified().unwrap();
    fs::File::options()
        .write(true)
        .open(&replacement)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    fs::rename(replacement, &audio).unwrap();
    let changed = probe_asset_metadata(&audio).unwrap();
    assert!(changed.duration_us > initial[2].duration_us + 1_000_000);
    assert_eq!(changed.duration_us, duration(&audio));
    assert_eq!(entries(), 2);
    fs::remove_file(&audio).unwrap();
    assert_eq!(
        probe_asset_metadata(&audio).unwrap_err().code,
        "file_not_found"
    );
}

fn voice_project(asset: Asset) -> Project {
    let mut p = Project::new("片尾台词", "16:9", "25");
    p.settings.width = 160;
    p.settings.height = 90;
    let shot = &mut p.episodes[0].scenes[0].shots[0];
    let voice = Take {
        id: new_id(),
        asset_id: asset.id.clone(),
        label: "片尾".into(),
        trim_in_us: asset.duration_us - 800_000,
        trim_out_us: asset.duration_us,
        volume: 1.,
        muted: false,
        rating: TakeRating::Normal,
        note: String::new(),
        created_at: now_iso(),
        origin: None,
    };
    shot.active_voice_id = Some(voice.id.clone());
    shot.voice_takes.push(voice);
    p.assets.push(asset);
    p
}

#[test]
fn underestimated_aac_tail_survives_cold_export_but_a_shortened_source_still_fails() {
    let root = Temp::new();
    // High bitrate opening, long quiet middle, distinct tail. A header-only
    // duration estimate depends on which part the tool sampled first.
    let original = root.encode(
        "原片.aac",
        &[
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=c=white:r=48000:d=1:a=0.36:s=87",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=mono:d=8.7",
            "-f",
            "lavfi",
            "-i",
            "sine=f=890:d=0.3:r=48000",
            "-filter_complex",
            "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]",
            "-map",
            "[a]",
            "-ac",
            "2",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
        ],
    );
    let mut asset = root.probe(&original);
    assert_eq!(asset.duration_us, duration(&original));
    assert!(asset.duration_us >= 10_000_000);
    let wave = wave(&asset);
    assert!(wave[1560..1590].iter().any(|&v| v > 10));
    assert!(wave[700..900].iter().all(|&v| v <= 4));

    // Copy to an independent file revision to exercise a fresh process's
    // metadata path without accessing the anonymous import cache.
    let moved = root.0.join("另一台电脑.aac");
    fs::copy(&original, &moved).unwrap();
    asset.source_path = moved.to_string_lossy().into_owned();
    let mut project = voice_project(asset);
    let path = root.0.join("剪辑.vedia.json");
    save_project_file(&path, &mut project).unwrap();
    let reopened = load_project_file(&path).unwrap();
    let output = root.0.join("成片.mp4");
    export_mp4(&reopened, &output).unwrap();
    let result = decoded(&output);
    assert!(result[..12000].iter().all(|v| v.unsigned_abs() < 250));
    assert!(result[28000..34000].iter().any(|v| v.unsigned_abs() > 1000));

    let previous = fs::read(&output).unwrap();
    let replacement = root.encode(
        "替换.aac",
        &["-f", "lavfi", "-i", "sine=f=800:d=1:r=48000", "-c:a", "aac"],
    );
    fs::copy(replacement, &moved).unwrap();
    assert_eq!(
        export_mp4(&reopened, &output).unwrap_err().code,
        "incomplete_video"
    );
    assert_eq!(fs::read(output).unwrap(), previous);
}
