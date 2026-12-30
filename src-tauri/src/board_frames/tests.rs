use super::*;

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("分镜 提取 {}", new_id())))
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn image(w: u32, h: u32, value: u8) -> Vec<u8> {
    let mut data = Vec::new();
    let mut encoder = png::Encoder::new(&mut data, w, h);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().unwrap();
    writer
        .write_image_data(&vec![value; (w * h * 4) as usize])
        .unwrap();
    writer.finish().unwrap();
    data
}

fn entries(root: &Path) -> usize {
    root.read_dir().unwrap().count()
}

#[test]
fn saves_exact_bytes_in_order_with_independent_media_for_each_edit() {
    let temp = Temp::new();
    let files: Vec<_> = (0..100).map(|n| image(3, 2, n)).collect();
    let bytes = files.concat();
    let first = store(&temp.0, &bytes, None, write_frame).unwrap();
    assert_eq!(first.len(), 100);
    let root = directory(&temp.0).unwrap();
    for (i, asset) in first.iter().enumerate() {
        let path = Path::new(&asset.source_path);
        assert_eq!(path.parent().unwrap().parent().unwrap(), root);
        assert!(asset
            .file_name
            .ends_with(&format!("-分镜-{:02}.png", i + 1)));
        assert_eq!(path.file_name().unwrap(), asset.file_name.as_str());
        assert_eq!(fs::read(path).unwrap(), files[i]);
        assert_eq!(asset.thumbnail_path.as_ref(), Some(&asset.source_path));
        assert_eq!((asset.width, asset.height), (Some(3), Some(2)));
        assert_eq!(asset.duration_us, 3_000_000);
        assert!(!asset.has_audio);
        assert_eq!(asset.kind, AssetKind::Image);
    }
    let second = store(&temp.0, &files[0], None, write_frame).unwrap();
    assert_ne!(first[0].id, second[0].id);
    assert_ne!(first[0].source_path, second[0].source_path);
    assert_eq!(fs::read(&first[0].source_path).unwrap(), files[0]);
    assert_eq!(entries(&root), 2);
}

#[test]
fn rejects_entire_bad_batch_before_app_data_is_created() {
    let temp = Temp::new();
    let good = image(3, 2, 255);
    let mut damaged = good.clone();
    let data = good.windows(4).position(|s| s == b"IDAT").unwrap() + 4;
    damaged[data] ^= 1;
    let mut bad_crc = good.clone();
    bad_crc[29] ^= 1;
    for invalid in [
        b"%PDF-fake".to_vec(),
        b"\x89PNG\r\n\x1a\n".to_vec(),
        good[..good.len() - 1].to_owned(),
        damaged,
        bad_crc,
    ] {
        let raw = [good.clone(), invalid].concat();
        let error = store(&temp.0, &raw, None, write_frame).unwrap_err();
        assert_eq!(error.code, "invalid_board_frame");
        assert!(error.message.contains("第 2 格"));
    }
    for (data, code) in [
        (vec![], "board_size"),
        (good.repeat(101), "board_count"),
        ([good, image(2, 3, 0)].concat(), "board_dimensions"),
        (image(MAX_SIDE + 1, 1, 0), "board_dimensions"),
    ] {
        assert_eq!(
            store(&temp.0, &data, None, write_frame).unwrap_err().code,
            code
        );
    }
    assert!(!temp.0.exists());
}

#[test]
fn rejects_animation_and_oversized_header_before_inflating_pixels() {
    let temp = Temp::new();
    let mut animated = Vec::new();
    let mut encoder = png::Encoder::new(&mut animated, 3, 2);
    encoder.set_animated(2, 0).unwrap();
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&[0; 6]).unwrap();
    writer.write_image_data(&[1; 6]).unwrap();
    writer.finish().unwrap();
    assert_eq!(
        store(&temp.0, &animated, None, write_frame)
            .unwrap_err()
            .code,
        "invalid_board_frame"
    );
    let mut oversized = Vec::new();
    let writer = png::Encoder::new(&mut oversized, 8000, 6001)
        .write_header()
        .unwrap();
    drop(writer);
    assert_eq!(
        store(&temp.0, &oversized, None, write_frame)
            .unwrap_err()
            .code,
        "board_dimensions"
    );
    assert!(!temp.0.exists());
}

#[test]
fn short_writes_remove_only_staged_files_and_keep_previous_sources() {
    check_space(Some(RESERVE + MAX_BYTES), MAX_BYTES).unwrap();
    assert_eq!(
        check_space(Some(RESERVE + MAX_BYTES - 1), MAX_BYTES)
            .unwrap_err()
            .code,
        "board_space"
    );
    let temp = Temp::new();
    let png = image(2, 3, 0);
    let original = store(&temp.0, &png, None, write_frame).unwrap();
    let mut written = 0;
    let error = store(&temp.0, &png.repeat(3), None, |file, bytes| {
        written += 1;
        if written == 2 {
            fs::write(file, &bytes[..12])?;
            return Err(io::ErrorKind::StorageFull.into());
        }
        write_frame(file, bytes)
    })
    .unwrap_err();
    assert_eq!(error.code, "board_write");
    assert_eq!(written, 2);
    assert_eq!(entries(&directory(&temp.0).unwrap()), 1);
    assert_eq!(fs::read(&original[0].source_path).unwrap(), png);
}

#[cfg(unix)]
#[test]
fn never_follows_an_application_or_board_folder_link() {
    use std::os::unix::fs::symlink;
    let temp = Temp::new();
    let original = temp.0.join("原件");
    fs::create_dir_all(&original).unwrap();
    symlink(&original, temp.0.join("链接")).unwrap();
    symlink(&original, temp.0.join("BoardFrames")).unwrap();
    for root in [&temp.0, &temp.0.join("链接")] {
        let error = store(root, &image(1, 1, 0), None, write_frame).unwrap_err();
        assert_eq!(error.code, "board_directory");
    }
    assert_eq!(entries(&original), 0);
}

#[test]
fn exact_png_boundary_truncation_is_not_a_smaller_successful_batch() {
    let temp = Temp::new();
    let png = image(3, 2, 200);
    for declared in [(2, png.len()), (1, png.len() * 2), (0, png.len())] {
        let error = store(&temp.0, &png, Some(declared), write_frame).unwrap_err();
        assert_eq!(error.code, "board_incomplete");
        assert!(!temp.0.exists());
    }
    let assets = store(
        &temp.0,
        &png.repeat(2),
        Some((2, 2 * png.len())),
        write_frame,
    )
    .unwrap();
    assert_eq!(assets.len(), 2);
}
