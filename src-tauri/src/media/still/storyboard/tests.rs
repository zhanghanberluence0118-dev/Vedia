use super::*;
use crate::{
    media::still::tests::{camera, project, Temp},
    model::AssetKind,
};
use std::{fs, io::Write, path::Path};

fn image(width: u32, height: u32, animated: bool) -> Vec<u8> {
    let mut png = Vec::new();
    let mut enc = png::Encoder::new(&mut png, width, height);
    enc.set_color(png::ColorType::Rgba);
    enc.add_text_chunk("Note".to_owned(), "not part of the picture".to_owned())
        .unwrap();
    if animated {
        enc.set_animated(1, 0).unwrap();
    }
    let mut out = enc.write_header().unwrap();
    out.write_image_data(&[255, 0, 0, 128].repeat((width * height) as usize))
        .unwrap();
    out.finish().unwrap();
    png
}

fn request(name: &[u8], image: &[u8]) -> Vec<u8> {
    [&(name.len() as u16).to_be_bytes()[..], name, image].concat()
}

#[test]
fn layout_bounds_include_tall_boards_and_limit_both_axes_before_allocation() {
    assert_eq!(size(16, 1, 4096, 256).unwrap(), (4096, 4096));
    assert_eq!(size(1, 1, 1, 1).unwrap(), (1, 1));
    assert_eq!(size(13, 3, 107, 99).unwrap(), (321, 495));
    assert_eq!(size(16, 4, 1024, 1024).unwrap(), (4096, 4096));
    for (count, cols, w, h) in [
        (0, 1, 1, 1),
        (17, 1, 1, 1),
        (1, 2, 1, 1),
        (5, 5, 1, 1),
        (1, 0, 1, 1),
        (1, 1, 0, 1),
        (1, 1, 1, 0),
        (1, 1, 4097, 1),
        (1, 1, 1, u32::MAX),
        (4, 2, 2049, 100),
        (16, 1, 1, 257),
        (1, u32::MAX, u32::MAX, u32::MAX),
    ] {
        assert!(size(count, cols, w, h).is_err());
    }
}

#[test]
fn mixed_originals_follow_request_order_cut_boundaries_and_black_mattes() {
    let temp = Temp::new();
    let movie = temp.0.join("现场.mov");
    let photo = temp.0.join("分镜原稿.png");
    camera(&movie, "0");
    let original = image(8, 16, false);
    fs::write(&photo, &original).unwrap();
    let mut p = project(&movie, AssetKind::Video);
    let mut second = project(&photo, AssetKind::Image);
    let mut shot = second.episodes[0].scenes[0].shots.remove(0);
    shot.number = 2;
    p.episodes[0].scenes[0].shots.push(shot);
    p.assets.push(second.assets.remove(0));
    // The project raster is larger than a single PNG request permits.
    // Each call must decode directly to its requested cell dimensions.
    p.settings.width = 7680;
    p.settings.height = 4320;
    let result = render(
        &p,
        &[120_000, 640_000, 639_999, 0, 1_280_000],
        2,
        160,
        160,
        &AtomicBool::new(false),
    )
    .unwrap();
    let sheet = decode(&result).unwrap();
    assert_eq!((sheet.width, sheet.height), (320, 480));
    assert_eq!(sheet.color, png::ColorType::Rgb);
    let pixel = |cell: usize, x: usize, y: usize| {
        let at = ((cell / 2 * 160 + y) * 320 + cell % 2 * 160 + x) * 3;
        &sheet.pixels[at..at + 3]
    };
    for (cell, index) in [(0, 15), (2, 27), (3, 12)] {
        let luma = (16 + 4 * index) * 255 / 219;
        for y in [35, 80, 124] {
            let actual = pixel(cell, 80, y);
            assert!(
                actual.iter().all(|&n| (i32::from(n) - luma).abs() <= 3),
                "frame {index}: {actual:?}"
            );
        }
        for y in [0, 34, 125, 159] {
            assert_eq!(pixel(cell, 80, y), [0; 3]);
        }
    }
    for cell in [1, 4] {
        assert_eq!(pixel(cell, 39, 80), [0; 3]);
        assert_eq!(pixel(cell, 40, 80), [128, 0, 0]);
        assert_eq!(pixel(cell, 119, 80), [128, 0, 0]);
        assert_eq!(pixel(cell, 120, 80), [0; 3]);
    }
    for y in 320..480 {
        assert!(sheet.pixels[(320 * y + 160) * 3..320 * (y + 1) * 3]
            .iter()
            .all(|&n| n == 0));
    }
    assert_eq!(fs::read(&photo).unwrap(), original);
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 2);
}

#[test]
fn single_and_many_cells_accept_odd_and_one_pixel_sizes() {
    let temp = Temp::new();
    let photo = temp.0.join("原稿.png");
    fs::write(&photo, image(4, 8, false)).unwrap();
    let p = project(&photo, AssetKind::Image);
    let cancel = AtomicBool::new(false);
    let odd = decode(&render(&p, &[0], 1, 101, 57, &cancel).unwrap()).unwrap();
    assert_eq!((odd.width, odd.height), (101, 57));
    assert_eq!(odd.pixels[..3], [0; 3]);
    let center = (28 * 101 + 50) * 3;
    assert_eq!(odd.pixels[center..center + 3], [128, 0, 0]);
    let strip = decode(&render(&p, &[0; 16], 1, 1, 1, &cancel).unwrap()).unwrap();
    assert_eq!((strip.width, strip.height), (1, 16));
    assert_eq!(strip.pixels, [128, 0, 0].repeat(16));
}

#[test]
fn bad_positions_and_unreadable_media_name_the_cell_without_returning_partial_results() {
    let temp = Temp::new();
    let photo = temp.0.join("原稿.png");
    fs::write(&photo, b"bad PNG").unwrap();
    let mut p = project(&photo, AssetKind::Image);
    p.episodes[0].scenes[0].number = 3;
    p.episodes[0].scenes[0].shots[0].number = 17;
    let run =
        |p: &Project, at: &[i64]| render(p, at, 2, 30, 20, &AtomicBool::new(false)).unwrap_err();
    // Cell 1 is corrupt, but invalid positions fail before any decoder opens.
    for t in [-1, 640_001, i64::MAX] {
        let err = run(&p, &[0, t]);
        assert!(err.message.starts_with("第 2 格 · "), "{err}");
    }
    let err = run(&p, &[0, 1]);
    assert!(
        err.message.starts_with("第 1 格 · 第 3 场第 17 镜 · "),
        "{err}"
    );
    for path in [
        "relative.png",
        "https://invalid.example/original.png",
        "file:///missing.png",
    ] {
        p.assets[0].source_path = path.into();
        let err = run(&p, &[0, 1]);
        assert!(
            err.message.starts_with("第 1 格 · 第 3 场第 17 镜 · "),
            "{err}"
        );
        assert!(err.message.contains("本地"));
    }
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 1);
}

#[test]
fn cancellation_is_scoped_to_the_running_or_queued_job_and_never_the_save_dialog() {
    let jobs = StoryboardJobs::default();
    for bad in ["", "  ", "id\n", &"x".repeat(129)] {
        assert!(jobs.begin(bad.into()).is_err());
        assert!(jobs.cancel(bad).is_err());
    }
    jobs.cancel("queued").unwrap();
    assert_eq!(jobs.begin("queued".into()).err().unwrap().code, "cancelled");
    let task = jobs.begin("one".into()).unwrap();
    assert_eq!(
        jobs.begin("two".into()).err().unwrap().code,
        "storyboard_busy"
    );
    assert!(jobs.saving().is_err());
    jobs.cancel("other").unwrap();
    assert!(!task.cancel.load(Ordering::Acquire));
    jobs.cancel("one").unwrap();
    let p = Project::new("取消", "16:9", "25");
    assert_eq!(
        render(&p, &[0], 1, 32, 32, &task.cancel).unwrap_err().code,
        "cancelled"
    );
    drop(task);
    jobs.cancel("one").unwrap();
    let next = jobs.begin("one".into()).unwrap();
    assert!(!next.cancel.load(Ordering::Acquire));
    drop(next);
    let saving = jobs.saving().unwrap();
    jobs.cancel("one").unwrap();
    assert!(!saving.cancel.load(Ordering::Acquire));
    assert!(jobs.begin("three".into()).is_err());
    drop(saving);
    assert!(jobs.begin("three".into()).is_ok());
}

#[test]
fn png_encoder_checks_the_cancellation_flag_during_output() {
    struct Stop<'a>(&'a StoryboardJobs);
    impl Write for Stop<'_> {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            self.0.cancel("print").unwrap();
            Ok(data.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let jobs = StoryboardJobs::default();
    let task = jobs.begin("print".into()).unwrap();
    let picture = Raster::rgb(512, 512, vec![0; 512 * 512 * 3]);
    assert!(picture.encode(Stop(&jobs), &task.cancel).is_err());
    assert!(task.cancel.load(Ordering::Acquire));
}

#[test]
fn saving_decodes_and_reencodes_alpha_pixels_without_text_or_file_metadata() {
    let temp = Temp::new();
    let frame = image(4, 3, false);
    let name = "雨夜·分镜图.png";
    let bytes = request(name.as_bytes(), &frame);
    let (suggestion, rgb) = packet(&bytes).unwrap();
    assert_eq!(suggestion, name);
    assert_eq!(rgb.color, png::ColorType::Rgba);
    assert_eq!(rgb.pixels, [255, 0, 0, 128].repeat(12));
    let output = temp.0.join(name);
    assert_eq!(save_selected(None, decode(&frame).unwrap()).unwrap(), None);
    assert!(!output.exists());
    assert_eq!(
        save_selected(Some(output.clone()), rgb).unwrap(),
        Some(output.to_string_lossy().into_owned())
    );
    let written = fs::read(&output).unwrap();
    let original = png::Decoder::new(Cursor::new(&frame)).read_info().unwrap();
    assert_eq!(original.info().uncompressed_latin1_text.len(), 1);
    let saved = png::Decoder::new(Cursor::new(&written))
        .read_info()
        .unwrap();
    assert!(saved.info().uncompressed_latin1_text.is_empty());
    assert_eq!(
        decode(&written).unwrap().pixels,
        [255, 0, 0, 128].repeat(12)
    );
    let long = format!("{}.png", "a".repeat(508));
    let packet_bytes = request(long.as_bytes(), &frame);
    assert_eq!(packet(&packet_bytes).unwrap().0, "分镜图.png");
}

#[test]
fn malformed_names_bodies_animation_trailing_data_and_damaged_checksums_are_refused() {
    let valid = image(2, 2, false);
    for bad in [
        "",
        "file.mov",
        ".png",
        "/tmp/a.png",
        "..\\a.png",
        "A:b.png",
        "a\n.png",
        "a\u{202e}.png",
        &format!("{}.png", "x".repeat(509)),
    ] {
        assert!(packet(&request(bad.as_bytes(), &valid)).is_err(), "{bad}");
    }
    assert!(packet(&request(b"\xff.png", &valid)).is_err());
    for bad in [
        &[][..],
        &[0],
        &[0, 1],
        &[0, 8, 1, 2, 3],
        &[255, 255, 1, 2, 3],
    ] {
        assert!(packet(bad).is_err());
    }
    let mut corrupt = valid.clone();
    let index = corrupt.windows(4).position(|w| w == b"IDAT").unwrap();
    corrupt[index + 4] ^= 1;
    // A zero-frame animation header can be silently ignored by PNG readers.
    let mut malformed = valid.clone();
    let animation = b"acTL\0\0\0\0\0\0\0\0";
    let crc = crc32fast::hash(animation).to_be_bytes();
    malformed.splice(33..33, [&8u32.to_be_bytes()[..], animation, &crc].concat());
    for bad in [
        vec![],
        b"not PNG".to_vec(),
        image(4097, 1, false),
        image(1, 4097, false),
        image(2, 2, true),
        malformed,
        corrupt,
        valid[..valid.len() - 1].to_vec(),
        [valid.as_slice(), b"extra"].concat(),
        valid.repeat(2),
    ] {
        assert!(packet(&request(b"grid.png", &bad)).is_err());
    }
}

#[test]
fn png_publication_never_replaces_a_file_symlink_or_racing_destination() {
    let temp = Temp::new();
    let output = temp.0.join("分镜.png");
    let picture = || Ok(Raster::rgb(1, 1, vec![1, 2, 3]));
    assert!(raster::save_new(Path::new("relative.png"), picture, || Ok(())).is_err());
    assert!(raster::save_new(&temp.0.join("bad.txt"), picture, || Ok(())).is_err());
    assert!(raster::save_new(&output, picture, || {
        fs::write(&output, b"other writer").unwrap();
        Ok(())
    })
    .is_err());
    assert!(raster::save_new(&output, picture, || Ok(())).is_err());
    assert_eq!(fs::read(&output).unwrap(), b"other writer");
    assert_eq!(fs::read_dir(&temp.0).unwrap().count(), 1);
    #[cfg(unix)]
    {
        let link = temp.0.join("链接.png");
        std::os::unix::fs::symlink("missing", &link).unwrap();
        assert!(raster::save_new(&link, picture, || Ok(())).is_err());
        assert!(link.is_symlink());
    }
}

#[test]
fn palette_transparency_is_in_the_pixels_and_sixteen_bit_samples_survive() {
    let mut png = Vec::new();
    let mut enc = png::Encoder::new(&mut png, 2, 1);
    enc.set_color(png::ColorType::Indexed);
    enc.set_palette(vec![1, 2, 3, 4, 5, 6]);
    enc.set_trns(vec![255, 127]);
    let mut out = enc.write_header().unwrap();
    out.write_image_data(&[0, 1]).unwrap();
    out.finish().unwrap();
    let image = decode(&png).unwrap();
    assert_eq!(image.color, png::ColorType::Rgba);
    assert_eq!(image.pixels, [1, 2, 3, 255, 4, 5, 6, 127]);

    let deep = Raster {
        width: 2,
        height: 1,
        color: png::ColorType::GrayscaleAlpha,
        depth: png::BitDepth::Sixteen,
        pixels: vec![0x12, 0x34, 0xaa, 0xbb, 0x0a, 0x0b, 0xff, 0xff],
    };
    let mut bytes = Vec::new();
    deep.encode(&mut bytes, &AtomicBool::new(false)).unwrap();
    let decoded = decode(&bytes).unwrap();
    assert_eq!(decoded.depth, deep.depth);
    assert_eq!(decoded.color, deep.color);
    assert_eq!(decoded.pixels, deep.pixels);
}

#[test]
fn noisy_pixel_streams_stay_inside_the_raw_packet_margin() {
    let mut n = 100003u32;
    let pixels = (0..128 * 128)
        .flat_map(|_| {
            n ^= n << 13;
            n ^= n >> 17;
            n ^= n << 5;
            n.to_le_bytes()
        })
        .collect();
    let image = Raster {
        width: 128,
        height: 128,
        color: png::ColorType::Rgba,
        depth: png::BitDepth::Eight,
        pixels,
    };
    let mut bytes = Vec::new();
    image.encode(&mut bytes, &AtomicBool::new(false)).unwrap();
    assert!(bytes.len() <= image.pixels.len() * 72 / 64);
    assert_eq!(decode(&bytes).unwrap().pixels, image.pixels);
}

#[cfg(unix)]
#[test]
fn a_replaced_staging_file_is_neither_published_nor_removed() {
    let temp = Temp::new();
    let target = temp.0.join("导出.png");
    let moved = temp.0.join("moved");
    let mut replacement = None;
    let result = raster::save_new(
        &target,
        || Ok(Raster::rgb(1, 1, vec![1, 2, 3])),
        || {
            let path = fs::read_dir(&temp.0)
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            fs::rename(&path, &moved).unwrap();
            fs::write(&path, b"other").unwrap();
            replacement = Some(path);
            Ok(())
        },
    );
    assert!(result.unwrap_err().message.contains("更改"));
    assert!(!target.exists());
    assert_eq!(fs::read(replacement.unwrap()).unwrap(), b"other");
    assert_eq!(decode(&fs::read(moved).unwrap()).unwrap().pixels, [1, 2, 3]);
}
