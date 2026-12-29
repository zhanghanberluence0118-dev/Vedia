//! Match browserMediaProbe.waveImage: 800 pairs of white columns on a clear
//! background. The timeline crops this image by source time, so generating
//! just the first few seconds would put edits in the wrong place.
use std::{
    io::Read,
    sync::atomic::{AtomicBool, Ordering},
};

const BARS: usize = 800;
const WIDTH: usize = BARS * 2;
const HEIGHT: usize = 64;
// Never retain the PCM track. Coarsen adjacent peak buckets in place as
// the stream grows, retaining at least 16 buckets per output bar.
const CAPACITY: usize = 32 * BARS;

pub(super) fn render(mut pcm: impl Read, cancel: &AtomicBool) -> Option<(Vec<u8>, u64)> {
    let mut peaks = Vec::<u16>::with_capacity(CAPACITY);
    let (mut count, mut span) = (0u64, 1u64);
    let mut data = [0u8; 32 * 1024];
    let mut left = 0;
    loop {
        if cancel.load(Ordering::Acquire) {
            return None;
        }
        let n = pcm.read(&mut data[left..]).ok()?;
        if n == 0 {
            break;
        }
        let total = left + n;
        let (frames, tail) = data[..total].as_chunks::<4>();
        for &[a, b, c, d] in frames {
            if count.is_multiple_of(span) {
                if peaks.len() == CAPACITY {
                    for i in 0..CAPACITY / 2 {
                        peaks[i] = peaks[i * 2].max(peaks[i * 2 + 1]);
                    }
                    peaks.truncate(CAPACITY / 2);
                    span *= 2;
                }
                peaks.push(0);
            }
            // Opposite-polarity stereo peaks must not cancel one another.
            let peak = i16::from_le_bytes([a, b])
                .unsigned_abs()
                .max(i16::from_le_bytes([c, d]).unsigned_abs());
            let slot = peaks.last_mut()?;
            *slot = (*slot).max(peak);
            count += 1;
        }
        left = tail.len();
        data.copy_within(total - left..total, 0);
    }
    if count == 0 || left != 0 {
        return None;
    }
    let mut pixels = vec![0; WIDTH * HEIGHT * 2];
    for i in 0..BARS {
        let start = i as u64 * count / BARS as u64;
        let end = ((i + 1) as u64 * count / BARS as u64).max(start + 1);
        let peak = *peaks[(start / span) as usize..=((end - 1) / span) as usize]
            .iter()
            .max()?;
        let h = ((f32::from(peak) / 32768.).sqrt() * 32.).round().max(1.) as usize;
        for y in 32 - h..32 + h {
            let x = (y * WIDTH + i * 2) * 2;
            pixels[x..x + 4].fill(255);
        }
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, WIDTH as u32, HEIGHT as u32);
        encoder.set_color(png::ColorType::GrayscaleAlpha);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(&pixels).ok()?;
        writer.finish().ok()?;
    }
    Some((bytes, count))
}
