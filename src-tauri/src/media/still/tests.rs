use super::*;
use crate::{
    model::{Asset, Shot, Take},
    timeutil::new_id,
};
use std::fs::{self, OpenOptions};
use std::io::BufReader;

pub(super) struct Temp(pub(super) PathBuf);
impl Temp {
    pub(super) fn new() -> Self {
        let path = std::env::temp_dir().join(new_id());
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn project(path: &Path, kind: AssetKind) -> Project {
    let mut p = Project::new("定格", "1:1", "25");
    p.settings.width = 320;
    p.settings.height = 320;
    let asset = Asset {
        id: new_id(),
        source_path: path.to_string_lossy().into_owned(),
        file_name: path.file_name().unwrap().to_string_lossy().into_owned(),
        kind,
        duration_us: 2_000_000,
        width: None,
        height: None,
        has_audio: false,
        thumbnail_path: None,
        origin: None,
    };
    let take = Take {
        id: new_id(),
        asset_id: asset.id.clone(),
        label: "现场".into(),
        trim_in_us: 480_000,
        trim_out_us: 1_120_000,
        volume: 1.,
        muted: false,
        rating: Default::default(),
        note: String::new(),
        created_at: String::new(),
        origin: None,
    };
    let shot = &mut p.episodes[0].scenes[0].shots[0];
    shot.dialogue_text = "不烧录".into();
    shot.active_picture_id = Some(take.id.clone());
    shot.picture_takes.push(take);
    p.assets.push(asset);
    p
}

fn png(path: &Path, size: (u32, u32)) -> Vec<u8> {
    let mut decoder = png::Decoder::new(BufReader::new(File::open(path).unwrap()))
        .read_info()
        .unwrap();
    let mut data = vec![0; decoder.output_buffer_size().unwrap()];
    let out = decoder.next_frame(&mut data).unwrap();
    assert_eq!((out.width, out.height), size);
    assert_eq!(out.color_type, png::ColorType::Rgb);
    data
}

pub(super) fn camera(path: &Path, offset: &str) {
    // The first video stream climbs four limited-range luma units per frame.
    // A later, default stream is deliberately yellow.
    assert!(Command::new(resolve_binary("ffmpeg").unwrap())
        .args([
            "-nostdin",
            "-v",
            "error",
            "-itsoffset",
            offset,
            "-f",
            "lavfi",
            "-i",
            "nullsrc=s=160x90:r=25:d=2,geq=lum=32+4*N:cb=128:cr=128",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:d=2",
            "-f",
            "lavfi",
            "-i",
            "color=c=yellow:s=160x90:r=25:d=2",
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-map",
            "2:v",
            "-c:v",
            "mpeg4",
            "-q:v",
            "1",
            "-threads:v",
            "1",
            "-c:a",
            "pcm_s16le",
            "-fps_mode",
            "passthrough",
            "-avoid_negative_ts",
            "disabled",
            "-disposition:v:0",
            "0",
            "-disposition:v:1",
            "default",
        ])
        .arg(path)
        .status()
        .unwrap()
        .success());
}

fn check_frame(p: &Project, t: i64, expected: i32, dir: &Path) {
    let path = dir.join(format!("输出 {t}.png"));
    plan(p, t).unwrap().save(p, &path).unwrap();
    let data = png(&path, (320, 320));
    let luma = (16 + 4 * expected) * 255 / 219;
    for y in [0, 65, 75, 160, 245, 260, 315] {
        let off = (y * 320 + 160) * 3;
        let pixel = &data[off..off + 3];
        if (70..250).contains(&y) {
            assert!(
                pixel.iter().all(|&v| (i32::from(v) - luma).abs() <= 3),
                "t={t}, expected frame {expected}: {pixel:?} vs {luma}"
            );
        } else {
            assert_eq!(pixel, [0, 0, 0]);
        }
    }
}

#[test]
fn active_cut_source_in_and_exclusive_tail() {
    let temp = Temp::new();
    let path = temp.0.join("原片.mov");
    camera(&path, "0");
    let mut p = project(&path, AssetKind::Video);
    let mut blank = Shot::new(2, "空镜");
    blank.fallback_duration_us = 3_520_000;
    p.episodes[0].scenes[0].shots.insert(0, blank);
    assert!(plan(&p, 3_519_999).is_err());
    check_frame(&p, 3_520_000, 12, &temp.0);
    check_frame(&p, 3_640_000, 15, &temp.0);
    check_frame(&p, 4_160_000, 27, &temp.0);
    assert!(plan(&p, 4_160_001).is_err());
    assert!(plan(&p, -1).is_err());
}

#[test]
fn delayed_camera_holds_its_first_picture_until_the_sound_clock_catches_up() {
    let temp = Temp::new();
    let path = temp.0.join("offset.mov");
    camera(&path, "0.32");
    let mut p = project(&path, AssetKind::Video);
    p.episodes[0].scenes[0].shots[0].picture_takes[0].trim_in_us = 0;
    check_frame(&p, 0, 0, &temp.0);
    check_frame(&p, 320_000, 0, &temp.0);
    check_frame(&p, 1_000_000, 17, &temp.0);
}

#[test]
fn transparent_still_has_a_black_matte_and_retains_custom_dimensions() {
    let temp = Temp::new();
    let path = temp.0.join("原画.png");
    let mut writer = png::Encoder::new(File::create(&path).unwrap(), 8, 16);
    writer.set_color(png::ColorType::Rgba);
    writer.set_depth(png::BitDepth::Eight);
    let mut writer = writer.write_header().unwrap();
    writer
        .write_image_data(&[255, 0, 0, 128].repeat(8 * 16))
        .unwrap();
    writer.finish().unwrap();
    let mut p = project(&path, AssetKind::Image);
    p.settings.width = 321;
    p.settings.height = 181;
    let output = temp.0.join("透明底.PNG");
    plan(&p, 640_000).unwrap().save(&p, &output).unwrap();
    let data = png(&output, (321, 181));
    assert_eq!(data[..3], [0, 0, 0]);
    let off = (90 * 321 + 160) * 3;
    assert_eq!(data[off..off + 3], [128, 0, 0]);
}

#[test]
fn bad_input_or_changed_sources_never_publish_a_partial_image() {
    let temp = Temp::new();
    let path = temp.0.join("原片.mov");
    let out = temp.0.join("新帧.png");
    fs::write(&path, b"invalid").unwrap();
    let mut p = project(&path, AssetKind::Video);
    let frame = plan(&p, 0).unwrap();
    assert!(frame.save(&p, &out).is_err());
    fs::write(&path, b"replaced").unwrap();
    assert!(frame.save(&p, &out).unwrap_err().message.contains("更改"));
    assert!(!out.exists());
    fs::remove_file(&path).unwrap();
    assert!(plan(&p, 0).is_err());
    camera(&path, "0");
    p.assets[0].duration_us = 5_000_000;
    p.episodes[0].scenes[0].shots[0].picture_takes[0].trim_out_us = 5_000_000;
    let error = plan(&p, 4_000_000).unwrap().save(&p, &out).unwrap_err();
    assert!(error.message.contains("短于"));
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 1);
}

#[test]
fn destination_is_png_only_exclusive_and_protects_unlinked_originals() {
    let temp = Temp::new();
    let path = temp.0.join("原画.png");
    let out = temp.0.join("已有.png");
    fs::write(&path, b"picture").unwrap();
    fs::write(&out, b"preserve").unwrap();
    let mut p = project(&path, AssetKind::Image);
    let missing = temp.0.join("离线.png");
    p.assets[0].thumbnail_path = Some(missing.to_string_lossy().into_owned());
    let frame = plan(&p, 0).unwrap();
    assert_eq!(frame.save(&p, &path).unwrap_err().code, "source_conflict");
    assert_eq!(
        frame.save(&p, &missing).unwrap_err().code,
        "source_conflict"
    );
    assert!(frame.save(&p, &out).unwrap_err().message.contains("同名"));
    assert!(frame
        .save(&p, &temp.0.join("bad.mp4"))
        .unwrap_err()
        .message
        .contains(".png"));
    assert!(frame.save(&p, Path::new("relative.png")).is_err());
    #[cfg(unix)]
    {
        let link = temp.0.join("链接.png");
        std::os::unix::fs::symlink("dangling", &link).unwrap();
        assert!(frame.save(&p, &link).unwrap_err().message.contains("同名"));
        assert!(link.is_symlink());
    }
    assert_eq!(fs::read(&out).unwrap(), b"preserve");
    assert_eq!(fs::read(&path).unwrap(), b"picture");
    assert!(!missing.exists());
    assert_eq!(
        suggested("剧名-01-03-000075f.png"),
        "剧名-01-03-000075f.png"
    );
    for bad in [
        "/tmp/overwrite.png",
        "../a.png",
        "a\\b.png",
        "A:\\a.png",
        "a\n.png",
        "x.mp4",
        ".png",
    ] {
        assert_eq!(suggested(bad), "当前帧.png");
    }
}

#[test]
fn fractional_rate_uses_the_absolute_cut_grid_and_bounds_the_surface() {
    let temp = Temp::new();
    let path = temp.0.join("test.mov");
    fs::write(&path, b"plan only").unwrap();
    let mut p = project(&path, AssetKind::Video);
    p.settings.fps = "29.97".into();
    let mut blank = Shot::new(2, "空");
    blank.fallback_duration_us = 517_000;
    p.episodes[0].scenes[0].shots.insert(0, blank);
    // round(0.54*29.97)-round(0.517*29.97)+round(0.48*29.97)=15
    assert!(plan(&p, 540_000)
        .unwrap()
        .timing
        .contains("trim=start_frame=15:end_frame=16"));
    p.settings.width = 8193;
    assert!(plan(&p, 540_000).is_err());
    p.settings.width = 4096;
    p.settings.height = 4097;
    assert!(plan(&p, 540_000).is_err());
}

#[test]
fn sparse_movie_holds_a_frame_that_began_before_the_source_in_point() {
    let temp = Temp::new();
    let path = temp.0.join("停留.mov");
    assert!(Command::new(resolve_binary("ffmpeg").unwrap())
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "nullsrc=s=160x90:r=25:d=2,geq=lum=32+4*N:cb=128:cr=128",
            "-vf",
            "select='eq(n,0)+eq(n,5)+eq(n,20)+eq(n,45)'",
            "-fps_mode",
            "passthrough",
            "-c:v",
            "mpeg4",
            "-q:v",
            "1",
            "-threads:v",
            "1"
        ])
        .arg(&path)
        .status()
        .unwrap()
        .success());
    let p = project(&path, AssetKind::Video);
    check_frame(&p, 120_000, 5, &temp.0);
    check_frame(&p, 320_000, 20, &temp.0);
}

#[test]
fn interrupted_copy_can_export_an_intact_frame_but_never_clones_an_absent_tail() {
    for name in ["短拷贝.mov", "短拷贝.mkv"] {
        let temp = Temp::new();
        let master = temp.0.join("master.mov");
        camera(&master, "0");
        let path = temp.0.join(name);
        let mut remux = Command::new(resolve_binary("ffmpeg").unwrap());
        remux
            .args(["-nostdin", "-v", "error", "-threads", "1", "-i"])
            .arg(&master)
            .args(["-map", "0:V:0", "-an", "-c:v", "copy"]);
        if name.ends_with(".mov") {
            remux.args(["-movflags", "+faststart"]);
        }
        assert!(remux.arg(&path).status().unwrap().success());

        // A clean packet boundary may look like a normal decoder EOF.
        // Retain both the declared two-second duration and the sample table.
        let positions = Command::new(resolve_binary("ffprobe").unwrap())
            .args([
                "-v",
                "error",
                "-select_streams",
                "V:0",
                "-show_entries",
                "packet=pos",
                "-of",
                "csv=p=0",
            ])
            .arg(&path)
            .output()
            .unwrap();
        let cutoff = std::str::from_utf8(&positions.stdout)
            .unwrap()
            .lines()
            .nth(34)
            .unwrap()
            .parse::<u64>()
            .unwrap();
        OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(cutoff)
            .unwrap();
        let mut p = project(&path, AssetKind::Video);
        p.episodes[0].scenes[0].shots[0].picture_takes[0].trim_out_us = 2_000_000;
        let dest = temp.0.join("损坏尾部.png");
        let tail = plan(&p, 1_200_000).unwrap();
        assert!(details::cached(tail.stamp).is_none());
        check_frame(&p, 0, 12, &temp.0);
        let rejected = || {
            let err = tail.save(&p, &dest).unwrap_err();
            assert_eq!(err.code, "incomplete_video", "{name}: {err}");
            assert!(!dest.exists());
        };
        rejected();
        crate::media::probe_asset_metadata(&path).unwrap();
        assert!(details::cached(tail.stamp).unwrap().partial.is_some());
        check_frame(&p, 120_000, 15, &temp.0);
        rejected();
    }
}
