//! Exercise the real local media tools. Fixtures only use built-in LGPL codecs.
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::AtomicBool,
};
use vedia_lib::{
    media::{export_mp4, probe_asset, render_mp4_range, resolve_binary, RenderRange},
    model::{Project, Shot, Take, TakeRating},
    timeutil::new_id,
};

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("Vedia 预览 {}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn ffmpeg() -> Command {
    let mut cmd = Command::new(resolve_binary("ffmpeg").expect("requires FFmpeg on PATH"));
    cmd.args(["-nostdin", "-v", "error", "-y", "-filter_threads", "1"]);
    cmd
}

fn ramp(path: &Path, seconds: u8) {
    // Give every source frame a different luminance so repeated or misplaced
    // frames are visible even if the output stream has the expected length.
    assert!(ffmpeg()
        .args([
            "-f",
            "lavfi",
            "-i",
            &format!("nullsrc=s=320x180:d={seconds}:r=24,geq=lum=16+4*N:cb=128:cr=128"),
            "-f",
            "lavfi",
            "-i",
            &format!("sine=f=440:d={seconds}:r=48000"),
            "-c:v",
            "mpeg4",
            "-q:v",
            "1",
            "-c:a",
            "pcm_s16le",
        ])
        .arg(path)
        .status()
        .unwrap()
        .success());
}

fn episode(dir: &Path) -> Project {
    let path = dir.join("灰阶 测试.mkv");
    ramp(&path, 2);
    let source = probe_asset(&path, dir).unwrap();
    let mut project = Project::new("标记小样", "16:9", "30000/1001");
    project.settings.width = 320;
    project.settings.height = 180;
    let shots = &mut project.episodes[0].scenes[0].shots;
    shots.push(Shot::new(2, "第二镜"));
    for (shot, start) in shots.iter_mut().zip([125_000, 1_125_000]) {
        let take = Take {
            id: new_id(),
            asset_id: source.id.clone(),
            label: "原片".into(),
            trim_in_us: start,
            trim_out_us: start + 650_000,
            volume: 1.0,
            muted: false,
            rating: TakeRating::Normal,
            note: String::new(),
            created_at: String::new(),
        };
        shot.dialogue_text = shot.title.clone();
        shot.active_picture_id = Some(take.id.clone());
        shot.picture_takes.push(take);
    }
    project.assets.push(source);
    project
}

fn decode_luma(path: &Path) -> Vec<u8> {
    let data = ffmpeg()
        .arg("-i")
        .arg(path)
        .args([
            "-an",
            "-vf",
            "scale=1:1,format=gray",
            "-fps_mode",
            "passthrough",
            "-f",
            "rawvideo",
            "-",
        ])
        .output()
        .unwrap();
    assert!(
        data.status.success(),
        "{}",
        String::from_utf8_lossy(&data.stderr)
    );
    data.stdout
}

#[test]
fn marked_frames_match_the_full_render_across_a_fractional_cut() {
    let temp = Temp::new();
    let project = episode(&temp.0);
    let full = temp.0.join("整集.mp4");
    export_mp4(&project, &full).unwrap();
    let all = decode_luma(&full);
    assert_eq!(all.len(), 39);
    assert!(all[18] + 20 < all[19]);
    for (start, end) in [(16, 23), (19, 20)] {
        let at = |frame: usize| ((frame * 1_001_000_000 + 15_000) / 30_000) as i64;
        let file = temp.0.join(format!("选段 {start}.mp4"));
        render_mp4_range(
            &project,
            &file,
            Some(RenderRange {
                start_us: at(start),
                end_us: at(end),
            }),
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        let clip = decode_luma(&file);
        assert_eq!(clip.len(), end - start);
        for (&actual, &expected) in clip.iter().zip(&all[start..end]) {
            assert!(actual.abs_diff(expected) <= 5, "{clip:?} vs {all:?}");
        }
    }
}

#[test]
fn shortened_source_never_replaces_a_good_delivery_with_an_incomplete_movie() {
    let temp = Temp::new();
    let project = episode(&temp.0);
    // A file with the same name was replaced outside Vedia after probing.
    // The first shot still decodes. The second starts past the new end.
    ramp(Path::new(&project.assets[0].source_path), 1);
    let file = temp.0.join("已审成片.mp4");
    fs::write(&file, b"approved").unwrap();
    let before = fs::read_dir(&temp.0).unwrap().count();
    let error = export_mp4(&project, &file).unwrap_err();
    assert_eq!(error.code, "incomplete_video", "{error}");
    assert_eq!(fs::read(&file).unwrap(), b"approved");
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), before);
}
