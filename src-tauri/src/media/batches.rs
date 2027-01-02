//! Small edits render in one process. Larger edits feed bounded batches into
//! a single H.264 session, then mux a continuous AAC track. There is no video
//! re-encode at batch boundaries and no AAC priming per shot.
use super::{
    cancelled,
    graph::{Graph, Plan, INPUT_LIMIT},
    incomplete_video, inspect_mp4, no_space, run_encoder, run_process, FramePipe, H264Encoder,
};
use crate::{archive::available_bytes, error::VediaError, timeutil::new_id};
use std::{
    fs,
    ops::Range,
    path::{Path, PathBuf},
    process::{ChildStdin, Stdio},
    sync::atomic::{AtomicBool, Ordering},
};

pub(super) struct Renderer<'a> {
    pub plan: &'a Plan<'a>,
    pub ffmpeg: &'a Path,
    pub stage: &'a Path,
    pub encoder: H264Encoder,
    pub cancel: &'a AtomicBool,
    pub progress: &'a (dyn Fn(u8) + Sync),
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(stage: &Path) -> Result<Self, VediaError> {
        let dir = stage.with_file_name(format!(".vedia-render-{}", new_id()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&dir).map_err(scratch_error)?;
        Ok(Self(dir))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // Only remove the private directory this job successfully created.
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn scratch_error(error: std::io::Error) -> VediaError {
    if error.kind() == std::io::ErrorKind::StorageFull {
        no_space()
    } else {
        VediaError::io("写入导出临时文件", error)
    }
}

fn ensure_space(dir: &Path, bytes: i128) -> Result<(), VediaError> {
    if bytes > 0 && available_bytes(dir).is_some_and(|free| i128::from(free) < bytes) {
        return Err(no_space());
    }
    Ok(())
}

fn frame_output(pipe: &ChildStdin) -> Result<Stdio, VediaError> {
    #[cfg(unix)]
    let output = std::os::fd::AsFd::as_fd(pipe)
        .try_clone_to_owned()
        .map(Stdio::from);
    #[cfg(windows)]
    let output = std::os::windows::io::AsHandle::as_handle(pipe)
        .try_clone_to_owned()
        .map(Stdio::from);
    output.map_err(|e| VediaError::io("连接画面编码器", e))
}

fn defaults(progress: bool) -> Vec<String> {
    let mut args = vec![
        "-nostdin",
        "-hide_banner",
        "-nostats",
        "-v",
        "error",
        "-xerror",
        "-y",
    ];
    if progress {
        args.extend(["-progress", "pipe:1"]);
    }
    args.into_iter().map(str::to_owned).collect()
}

fn add(args: &mut Vec<String>, options: &[&str]) {
    args.extend(options.iter().map(|s| (*s).to_owned()));
}

fn pcm(args: &mut Vec<String>, path: &Path) {
    add(
        args,
        &[
            "-map",
            "[aout]",
            "-c:a",
            "pcm_f32le",
            "-ac",
            "2",
            "-rf64",
            "auto",
            "-f",
            "wav",
        ],
    );
    args.push(path.to_string_lossy().into_owned());
}

impl Renderer<'_> {
    pub fn check(&self) -> Result<(), VediaError> {
        if self.cancel.load(Ordering::Acquire) {
            Err(cancelled())
        } else {
            Ok(())
        }
    }

    fn video_codec(&self, args: &mut Vec<String>) {
        add(
            args,
            &[
                "-r:v",
                &self.plan.rate,
                "-fps_mode:v",
                "cfr",
                "-c:v",
                self.encoder.name(),
                "-pix_fmt",
                "yuv420p",
            ],
        );
        // The scaler groups both BT.601 variants internally. Keep the
        // source's original matrix identifier in the encoded stream.
        if let Some(first) = self.plan.first_video() {
            args.extend_from_slice(&first.color_options);
        }
        if self.encoder != H264Encoder::X264 {
            // Avoid reordered timestamps clipping the last frame on macOS
            // and keep Media Foundation on a constant decode order.
            add(args, self.encoder.acceleration());
            add(args, &["-bf:v", "0", "-b:v", "8M"]);
        } else {
            add(args, &["-preset", "veryfast", "-crf", "20"]);
        }
    }

    fn finish_mp4(&self, args: &mut Vec<String>) {
        add(
            args,
            &[
                "-map",
                "[aout]",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-ar",
                &self.plan.settings.audio_sample_rate.to_string(),
                "-ac",
                "2",
                "-movflags",
                "+faststart",
            ],
        );
        args.push(self.stage.to_string_lossy().into_owned());
    }

    pub fn run(&self) -> Result<(), VediaError> {
        let plan = self.plan;
        let batches = plan.batches();
        if batches.len() == 1 {
            let mut graph = plan.pictures(batches[0].clone());
            if graph.input_count() + plan.music.len() <= INPUT_LIMIT {
                plan.add_music(&mut graph, 0..plan.music.len());
                plan.finish_audio_master(&mut graph, plan.samples(), None, true);
                let mut args = defaults(true);
                let script = graph.append_to(&mut args, false);
                add(&mut args, &["-map", "[vout]"]);
                self.video_codec(&mut args);
                self.finish_mp4(&mut args);
                return run_encoder(
                    self.ffmpeg,
                    &args,
                    script.as_deref(),
                    plan.duration(),
                    || self.check(),
                    self.progress,
                );
            }
        }
        self.bounded(&batches)
    }

    fn bounded(&self, batches: &[Range<usize>]) -> Result<(), VediaError> {
        self.check()?;
        let plan = self.plan;
        let scratch = Scratch::new(self.stage)?;
        let dir = &scratch.0;
        let video = dir.join("picture.mp4");
        let has_clip_audio = plan.has_clip_audio();
        // Leave room for the rendered picture and a previous mix in every pass.
        let groups = plan.music.len().div_ceil(INPUT_LIMIT - 2).max(1);
        // Floating-point stereo costs eight bytes per sample. Keep at most
        // the incoming and outgoing mix. With silent takes, don't stage PCM.
        let layers = (usize::from(has_clip_audio) + groups - 1).min(2);
        let pcm_bytes = plan.samples() * 8;
        ensure_space(dir, pcm_bytes * layers as i128)?;

        let mut args = defaults(true);
        let s = plan.settings;
        add(
            &mut args,
            &[
                "-threads",
                "1",
                "-f",
                "rawvideo",
                "-pixel_format",
                "yuv420p",
                "-video_size",
                &format!("{}x{}", s.width, s.height),
                "-framerate",
                &plan.rate,
            ],
        );
        // Raw pixels do not carry color tags. Match the first visible
        // picture used by the single-graph concat filter.
        if let Some(first) = plan.first_video() {
            args.extend_from_slice(&first.color_options);
        }
        add(&mut args, &["-i", "pipe:0", "-an"]);
        self.video_codec(&mut args);
        args.push(video.to_string_lossy().into_owned());

        let mut parts = Vec::new();
        let video_end = if groups > 1 { 75 } else { 90 };
        let mut feed = |pipe: &ChildStdin| {
            for (index, batch) in batches.iter().enumerate() {
                self.check()?;
                // Stop before reopening changed takes, without rescanning an
                // entire feature-length project before every small batch.
                if index > 0 {
                    let inputs = plan.shots[batch.clone()]
                        .iter()
                        .flat_map(|shot| shot.picture_asset.iter().chain(&shot.voice_asset));
                    plan.sources.verify_inputs(inputs)?;
                }
                let mut graph = plan.pictures(batch.clone());
                if has_clip_audio {
                    plan.finish_audio(&mut graph, plan.batch_samples(batch), None);
                }
                let mut part = defaults(false);
                let script = graph.append_to(&mut part, true);
                add(
                    &mut part,
                    &[
                        "-map",
                        "[vout]",
                        "-c:v",
                        "rawvideo",
                        "-threads:v",
                        "1",
                        "-pix_fmt",
                        "yuv420p",
                        "-fps_mode:v",
                        "passthrough",
                        "-f",
                        "rawvideo",
                        "pipe:1",
                    ],
                );
                if has_clip_audio {
                    let name = format!("sound-{index}.wav");
                    pcm(&mut part, &dir.join(&name));
                    parts.push(name);
                }
                run_process(
                    self.ffmpeg,
                    &part,
                    script.as_deref(),
                    0,
                    || self.check(),
                    &|_| {},
                    FramePipe::Produce(frame_output(pipe)?),
                )?;
            }
            Ok(())
        };
        run_process(
            self.ffmpeg,
            &args,
            None,
            plan.duration(),
            || self.check(),
            &|pct| (self.progress)((usize::from(pct) * video_end / 100) as u8),
            FramePipe::Consume(&mut feed),
        )?;
        self.check()?;
        let encoded = inspect_mp4(&video)?;
        if i128::from(encoded.frames) != plan.frames {
            return Err(incomplete_video());
        }
        (self.progress)(video_end as u8);
        let video_bytes = i128::from(fs::metadata(&video).map_err(scratch_error)?.len());

        // The concat demuxer opens one generated PCM file at a time. Only
        // fixed ASCII basenames go into the manifest, never source paths.
        let manifest = dir.join("clips.ffconcat");
        if has_clip_audio {
            let mut list = "ffconcat version 1.0\n".to_owned();
            for name in &parts {
                list.push_str(&format!("file {name}\n"));
            }
            fs::write(&manifest, list).map_err(scratch_error)?;
        }
        for group in 0..groups {
            self.check()?;
            let final_pass = group + 1 == groups;
            // Other applications can have consumed space during encoding.
            ensure_space(dir, if final_pass { video_bytes } else { pcm_bytes })?;
            let mut graph = Graph::default();
            if final_pass {
                graph.file(&video.to_string_lossy());
            }
            let previous = dir.join(format!("mix-{group}.wav"));
            let base = if group > 0 {
                Some(graph.file(&previous.to_string_lossy()))
            } else if has_clip_audio {
                Some(graph.input(vec![
                    "-protocol_whitelist".into(),
                    "file".into(),
                    "-f".into(),
                    "concat".into(),
                    "-safe".into(),
                    "1".into(),
                    "-i".into(),
                    manifest.to_string_lossy().into_owned(),
                ]))
            } else {
                None
            };
            let start = group * (INPUT_LIMIT - 2);
            let end = ((group + 1) * (INPUT_LIMIT - 2)).min(plan.music.len());
            plan.sources
                .verify_inputs(plan.music[start..end].iter().map(|&(_, asset, _)| asset))?;
            plan.add_music(&mut graph, start..end);
            plan.finish_audio_master(&mut graph, plan.samples(), base, final_pass);
            let mut args = defaults(true);
            let script = graph.append_to(&mut args, true);
            if final_pass {
                add(&mut args, &["-map", "0:v:0", "-c:v", "copy"]);
                self.finish_mp4(&mut args);
            } else {
                pcm(&mut args, &dir.join(format!("mix-{}.wav", group + 1)));
            }
            run_encoder(
                self.ffmpeg,
                &args,
                script.as_deref(),
                plan.duration(),
                || self.check(),
                &|pct| {
                    (self.progress)(
                        (video_end
                            + (group * 100 + usize::from(pct)) * (100 - video_end) / (groups * 100))
                            as u8,
                    )
                },
            )?;
            if !final_pass {
                if group > 0 {
                    fs::remove_file(previous).map_err(scratch_error)?;
                } else {
                    for name in &parts {
                        fs::remove_file(dir.join(name)).map_err(scratch_error)?;
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(unix, windows))]
    #[test]
    fn impossible_pcm_reservation_leaves_no_scratch_directory() {
        let path = {
            let job = Scratch::new(&std::env::temp_dir().join("成片.mp4")).unwrap();
            assert_eq!(
                ensure_space(&job.0, i128::MAX).unwrap_err().code,
                "no_space"
            );
            job.0.clone()
        };
        assert!(!path.exists());
    }
}
