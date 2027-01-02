//! Inspect the stereo sample stream just before AAC encoding. Keep the MP4
//! renderer's trim, delay, resampling, level and fade filters in one place.
use super::{
    capture,
    graph::{Graph, Plan, INPUT_LIMIT},
    resolve_binary, RenderRange,
};
use crate::{error::VediaError, model::Project};
use serde::Serialize;
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const MAX_US: i64 = 60_000_000;
const LIMIT: Duration = Duration::from_secs(90);
const BYTES_PER_FRAME: usize = 8; // two little-endian f32 samples

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MixAnalysis {
    pub left: f64,
    pub right: f64,
    pub peak_us: i64,
    pub first_over_us: Option<i64>,
    pub over_samples: u64,
    pub samples: u64,
    pub sample_rate: u32,
}

#[derive(Default)]
struct Meter {
    left: f32,
    right: f32,
    peak: u64,
    first_over: Option<u64>,
    over: u64,
    frames: u64,
}

impl Meter {
    fn observe(&mut self, pcm: &[u8]) -> Option<()> {
        let (frames, remainder) = pcm.as_chunks::<BYTES_PER_FRAME>();
        if !remainder.is_empty() {
            return None;
        }
        for &[a, b, c, d, e, f, g, h] in frames {
            let left = f32::from_le_bytes([a, b, c, d]).abs();
            let right = f32::from_le_bytes([e, f, g, h]).abs();
            if !left.is_finite() || !right.is_finite() {
                return None;
            }
            let current = left.max(right);
            if current > self.left.max(self.right) {
                self.peak = self.frames;
            }
            if current > 1.0 {
                self.first_over.get_or_insert(self.frames);
                self.over += 1;
            }
            self.left = self.left.max(left);
            self.right = self.right.max(right);
            self.frames += 1;
        }
        Some(())
    }

    fn result(self, range: RenderRange, sample_rate: u32) -> MixAnalysis {
        // The graph rounds absolute times to samples before subtracting the
        // in-point. Invert that mapping instead of rounding the mark again.
        let rate = i128::from(sample_rate);
        let first = (i128::from(range.start_us) * rate + 500_000) / 1_000_000;
        let position = |index: u64| {
            let time = ((first + i128::from(index)) * 1_000_000 + rate / 2) / rate;
            time.clamp(i128::from(range.start_us), i128::from(range.end_us - 1)) as i64
        };
        MixAnalysis {
            left: f64::from(self.left),
            right: f64::from(self.right),
            peak_us: if self.left == 0.0 && self.right == 0.0 {
                range.start_us
            } else {
                position(self.peak)
            },
            first_over_us: self.first_over.map(position),
            over_samples: self.over,
            samples: self.frames,
            sample_rate,
        }
    }
}

fn failed() -> VediaError {
    VediaError::new(
        "mix_failed",
        "无法读取完整混音。请检查原声、配音和配乐文件，或缩短选段后重试。",
    )
}

fn cancelled() -> VediaError {
    VediaError::new("cancelled", "已停止检查混音峰值。")
}

fn no_audio() -> VediaError {
    VediaError::new(
        "mix_no_audio",
        "此区间没有可听的声音。请检查静音、音量和入出点。",
    )
}

// Only an intermediate pass needs to retain PCM. The final pass measures
// each block immediately. Reject a truncated or padded pass in its entirety.
enum Output<'a> {
    Measure(&'a mut Meter),
    Retain(&'a mut Vec<u8>),
}

impl Output<'_> {
    fn read(&mut self, mut input: impl Read, frames: usize, cancel: &AtomicBool) -> Option<()> {
        let mut block = [0u8; 32 * 1024];
        let mut left = frames.checked_mul(BYTES_PER_FRAME)?;
        while left > 0 {
            if cancel.load(Ordering::Acquire) {
                return None;
            }
            let n = left.min(block.len());
            let data = &mut block[..n];
            input.read_exact(data).ok()?;
            match self {
                Self::Measure(meter) => meter.observe(data)?,
                Self::Retain(pcm) => pcm.extend_from_slice(data),
            }
            left -= n;
        }
        (input.read(&mut block[..1]).ok()? == 0).then_some(())
    }
}

struct Analyzer<'a> {
    ffmpeg: &'a Path,
    cancel: &'a AtomicBool,
    started: Instant,
}

impl Analyzer<'_> {
    fn check(&self) -> Result<(), VediaError> {
        if self.cancel.load(Ordering::Acquire) {
            return Err(cancelled());
        }
        if self.started.elapsed() >= LIMIT {
            return Err(VediaError::new(
                "mix_timeout",
                "检查用时过长。请缩短入点和出点之间的选段后重试。",
            ));
        }
        Ok(())
    }

    fn pass(
        &self,
        graph: Graph,
        frames: usize,
        previous: Option<&[u8]>,
        mut output: Output<'_>,
    ) -> Result<(), VediaError> {
        self.check()?;
        if frames == 0 {
            return Ok(());
        }
        let mut args = Vec::new();
        // The graph contains at most 16 audio inputs. The standard input
        // belongs exclusively to the previous mix, never a filter script.
        if graph.append_to(&mut args, true).is_some() {
            return Err(failed());
        }
        let mut command = Command::new(self.ffmpeg);
        command
            .args([
                "-nostdin",
                "-hide_banner",
                "-nostats",
                "-v",
                "error",
                "-xerror",
            ])
            .args(args)
            .args([
                "-map",
                "[aout]",
                "-c:a",
                "pcm_f32le",
                "-ac",
                "2",
                "-f",
                "f32le",
                "pipe:1",
            ])
            .stdin(Stdio::null());
        let complete = capture::exchange(
            command,
            previous,
            self.cancel,
            LIMIT.saturating_sub(self.started.elapsed()),
            |stream| output.read(stream, frames, self.cancel),
        );
        self.check()?;
        complete.ok_or_else(failed)
    }

    fn measure(&self, plan: &Plan<'_>, meter: &mut Meter) -> Result<(), VediaError> {
        let frames = usize::try_from(plan.samples()).map_err(|_| failed())?;
        let batches = plan.sound_batches();
        if batches.len() == 1 {
            let mut graph = plan.sound(batches[0].clone());
            if graph.input_count() + plan.music.len() <= INPUT_LIMIT {
                plan.add_music(&mut graph, 0..plan.music.len());
                plan.finish_audio_master(&mut graph, plan.samples(), None, true);
                return self.pass(graph, frames, None, Output::Measure(meter));
            }
        }

        // Follow the renderer's bounded mix: join the consecutive dialogue
        // blocks, then add overlapping music in its original project order.
        let mut previous = Vec::new();
        if plan.has_clip_audio() {
            if !plan.music.is_empty() {
                previous
                    .try_reserve_exact(frames * BYTES_PER_FRAME)
                    .map_err(|_| failed())?;
            }
            let master_later =
                plan.music.is_empty() && plan.settings.loudness_target().is_some();
            if master_later {
                previous
                    .try_reserve_exact(frames * BYTES_PER_FRAME)
                    .map_err(|_| failed())?;
            }
            for batch in batches {
                self.check()?;
                plan.sources.verify_inputs(
                    plan.shots[batch.clone()]
                        .iter()
                        .flat_map(|shot| shot.picture_asset.iter().chain(&shot.voice_asset)),
                )?;
                let count = plan.batch_samples(&batch);
                let mut graph = plan.sound(batch);
                plan.finish_audio(&mut graph, count, None);
                let output = if plan.music.is_empty() && !master_later {
                    Output::Measure(meter)
                } else {
                    Output::Retain(&mut previous)
                };
                self.pass(
                    graph,
                    usize::try_from(count).map_err(|_| failed())?,
                    None,
                    output,
                )?;
            }
            if master_later {
                let mut graph = Graph::audio_only();
                let base = graph.input(vec![
                    "-f".into(),
                    "f32le".into(),
                    "-ar".into(),
                    plan.settings.audio_sample_rate.to_string(),
                    "-ac".into(),
                    "2".into(),
                    "-i".into(),
                    "pipe:0".into(),
                ]);
                plan.finish_audio_master(&mut graph, plan.samples(), Some(base), true);
                return self.pass(graph, frames, Some(previous.as_slice()), Output::Measure(meter));
            }
        }
        for start in (0..plan.music.len()).step_by(INPUT_LIMIT - 2) {
            self.check()?;
            let end = (start + INPUT_LIMIT - 2).min(plan.music.len());
            plan.sources
                .verify_inputs(plan.music[start..end].iter().map(|&(_, asset, _)| asset))?;
            let mut graph = Graph::audio_only();
            let input = (!previous.is_empty()).then_some(previous.as_slice());
            let base = input.map(|_| {
                graph.input(vec![
                    "-f".into(),
                    "f32le".into(),
                    "-ar".into(),
                    plan.settings.audio_sample_rate.to_string(),
                    "-ac".into(),
                    "2".into(),
                    "-i".into(),
                    "pipe:0".into(),
                ])
            });
            plan.add_music(&mut graph, start..end);
            plan.finish_audio_master(&mut graph, plan.samples(), base, end == plan.music.len());
            if end == plan.music.len() {
                return self.pass(graph, frames, input, Output::Measure(meter));
            }
            let mut next = Vec::new();
            next.try_reserve_exact(frames * BYTES_PER_FRAME)
                .map_err(|_| failed())?;
            self.pass(graph, frames, input, Output::Retain(&mut next))?;
            previous = next;
        }
        Ok(())
    }
}

pub fn analyze_mix(
    project: &Project,
    range: Option<RenderRange>,
    cancel: &AtomicBool,
) -> Result<MixAnalysis, VediaError> {
    if cancel.load(Ordering::Acquire) {
        return Err(cancelled());
    }
    let rate = project.settings.audio_sample_rate;
    if !(1..=192_000).contains(&rate) {
        return Err(VediaError::new(
            "invalid_sample_rate",
            "当前工程的采样率不支持峰值检查。",
        ));
    }
    let range = range.unwrap_or_else(|| RenderRange {
        start_us: 0,
        // Count the full clock without cloning every shot in a long edit.
        end_us: project.assemble_episode_range(Some(0..0)).1,
    });
    if range.end_us.saturating_sub(range.start_us) > MAX_US {
        return Err(VediaError::new(
            "mix_too_long",
            "一次可检查 60 秒。请用入点和出点选择不超过 60 秒的区间。",
        ));
    }
    let mut plan = Plan::for_mix(project, range).map_err(|error| match error.code.as_str() {
        "empty_episode" => no_audio(),
        "bad_range" => VediaError::new("bad_range", "请在本集内选择有效的声音区间。"),
        _ => error,
    })?;
    if plan.samples() < 1 {
        return Err(VediaError::new(
            "bad_range",
            "所选区间不足一个采样，请延长选段。",
        ));
    }
    if !plan.has_clip_audio() && plan.music.is_empty() {
        return Err(no_audio());
    }
    let ffmpeg = resolve_binary("ffmpeg").ok_or_else(|| {
        VediaError::new("ffmpeg_missing", "找不到峰值检查工具，请检查桌面版安装。")
    })?;
    let analyzer = Analyzer {
        ffmpeg: &ffmpeg,
        cancel,
        started: Instant::now(),
    };
    let mut meter = Meter::default();
    let result = (|| {
        plan.sources.prepare(cancel, &|_| {})?;
        analyzer.measure(&plan, &mut meter)?;
        plan.sources.verify(cancel)?;
        analyzer.check()?;
        if i128::from(meter.frames) != plan.samples() {
            return Err(failed());
        }
        Ok(meter.result(range, rate))
    })();
    result.map_err(|error| match error.code.as_str() {
        "cancelled" => cancelled(),
        "incomplete_video" => VediaError::new(
            "incomplete_audio",
            "部分音频短于当前选段。请检查素材或缩短选段。",
        ),
        "source_changed" => VediaError::new(
            "source_changed",
            "检查期间素材发生了变化。请核对原件后重试。",
        ),
        _ => error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_or_incomplete_pcm_never_yields_a_partial_report() {
        let cancel = AtomicBool::new(false);
        let mut meter = Meter::default();
        let mut output = Output::Measure(&mut meter);
        assert!(output.read(&[0; 7][..], 1, &cancel).is_none());
        assert!(output.read(&[0; 9][..], 1, &cancel).is_none());
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let bytes = [0.0f32.to_le_bytes(), bad.to_le_bytes()].concat();
            assert!(output.read(bytes.as_slice(), 1, &cancel).is_none());
        }
    }
}
