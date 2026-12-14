use crate::error::VediaError;
use crate::model::{asset_duration_us, safe_relative, AssetKind, Project, TrackKind};
use crate::probe::{self, path_arg};
use crate::subtitles::to_srt;
use crate::timeutil::{self, us_to_ffmpeg, us_to_millis};
use crate::tools;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

#[derive(Debug, Clone)]
pub struct InputSpec {
    pub args: Vec<String>,
    key: String,
}

#[derive(Debug, Clone)]
pub struct ExportPlan {
    pub inputs: Vec<InputSpec>,
    pub filter: String,
    pub duration_us: i64,
    pub video_encoder: String,
    pub srt: String,
    pub burn_subtitles: bool,
}

#[derive(Debug, Clone)]
pub struct ExportReport {
    pub output_path: PathBuf,
    pub duration_us: Option<i64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub frame_rate: Option<String>,
    pub has_audio: bool,
    pub burned_subtitles: bool,
    pub video_encoder: String,
    pub sidecar_srt: Option<PathBuf>,
}

pub struct ExportRuntime {
    pub cancel: Arc<AtomicBool>,
    pub pid: Arc<AtomicU32>,
    pub progress: Arc<AtomicU32>,
}

pub fn build_export_plan(project: &Project, dir: &Path) -> Result<ExportPlan, VediaError> {
    let encoder = tools::ensure_export_encoder()?;
    let index = project.active_index()?;
    let episode = &project.episodes[index];
    let mut pictures: Vec<_> = episode
        .track(TrackKind::Picture)?
        .clips
        .iter()
        .filter(|clip| clip.enabled)
        .cloned()
        .collect();
    pictures.sort_by_key(|clip| clip.timeline_start_us);
    if pictures.is_empty() {
        return Err(VediaError::new(
            "empty_timeline",
            "当前集的画面轨是空的，还不能导出。",
        ));
    }
    for clip in episode.tracks.iter().flat_map(|track| &track.clips) {
        if let Some(asset_id) = &clip.asset_id {
            let asset = project.asset(asset_id)?;
            let path = dir.join(safe_relative(&asset.relative_path)?);
            if !path.is_file() {
                return Err(VediaError::new(
                    "missing_media",
                    format!(
                        "缺少素材文件：{}。已停止导出，没有写出成片。",
                        asset.original_name
                    ),
                ));
            }
        }
    }
    let duration_us = pictures
        .iter()
        .map(|clip| clip.timeline_start_us + clip.timeline_duration_us)
        .max()
        .unwrap_or(0);
    if duration_us <= 0 {
        return Err(VediaError::new("empty_timeline", "时间线时长是 0。"));
    }

    let width = project.settings.width;
    let height = project.settings.height;
    let fps = project.settings.fps.clone();
    let rate = timeutil::ffmpeg_rate(&fps);
    let sample_rate = project.settings.audio_sample_rate;
    let mut inputs: Vec<InputSpec> = Vec::new();
    let mut parts: Vec<String> = Vec::new();
    let mut labels = Vec::new();

    for (n, clip) in pictures.iter().enumerate() {
        let label = format!("v{n}");
        let span = clip.source_out_us - clip.source_in_us;
        let pad_us = clip.timeline_duration_us - span;
        let chain = scale_chain(width, height, &rate);
        if clip.generated.as_deref() == Some("black") || clip.asset_id.is_none() {
            let index = push_input(
                &mut inputs,
                format!("black-{n}"),
                vec![
                    "-f".into(),
                    "lavfi".into(),
                    "-i".into(),
                    format!(
                        "color=c=black:s={width}x{height}:r={rate}:d={}",
                        us_to_ffmpeg(clip.timeline_duration_us)
                    ),
                ],
            );
            parts.push(format!(
                "[{index}:v:0]setsar=1,fps={rate},format=yuv420p,setpts=PTS-STARTPTS[{label}]"
            ));
        } else {
            let asset = project.asset(clip.asset_id.as_deref().unwrap())?;
            let path = dir.join(safe_relative(&asset.relative_path)?);
            if asset.kind == AssetKind::Image {
                let index = push_input(
                    &mut inputs,
                    format!("image-{n}-{}", asset.id),
                    vec![
                        "-loop".into(),
                        "1".into(),
                        "-framerate".into(),
                        rate.clone(),
                        "-t".into(),
                        us_to_ffmpeg(clip.timeline_duration_us),
                        "-i".into(),
                        path_arg(&path),
                    ],
                );
                parts.push(format!(
                    "[{index}:v:0]{chain},trim=duration={},setpts=PTS-STARTPTS[{label}]",
                    us_to_ffmpeg(clip.timeline_duration_us)
                ));
            } else {
                let index = push_file_input(&mut inputs, &path);
                let pad = if clip.hold_last_frame && pad_us > 1_000 {
                    format!(
                        ",tpad=stop_mode=clone:stop_duration={}",
                        us_to_ffmpeg(pad_us)
                    )
                } else {
                    String::new()
                };
                parts.push(format!(
                    "[{index}:v:0]trim=start={}:end={},setpts=PTS-STARTPTS{pad},{chain}[{label}]",
                    us_to_ffmpeg(clip.source_in_us),
                    us_to_ffmpeg(clip.source_out_us)
                ));
            }
        }
        labels.push(format!("[{label}]"));
    }
    parts.push(format!(
        "{}concat=n={}:v=1:a=0[vcat]",
        labels.join(""),
        pictures.len()
    ));

    let mut audio_labels = Vec::new();
    let mut audio_n = 0usize;
    for track in &episode.tracks {
        if !track.kind.is_audio() || track.muted {
            continue;
        }
        for clip in &track.clips {
            if !clip.enabled {
                continue;
            }
            let Some(asset_id) = &clip.asset_id else {
                continue;
            };
            let asset = project.asset(asset_id)?;
            if !asset.probe.as_ref().is_some_and(|probe| probe.has_audio) {
                continue;
            }
            let path = dir.join(safe_relative(&asset.relative_path)?);
            let index = push_file_input(&mut inputs, &path);
            let mut out = clip.source_out_us;
            if let Some(dur) = asset_duration_us(asset) {
                if out > dur {
                    out = dur;
                }
            }
            if out <= clip.source_in_us {
                continue;
            }
            let label = format!("a{audio_n}");
            let delay = us_to_millis(clip.timeline_start_us);
            parts.push(format!(
                "[{index}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo,adelay={delay}|{delay}[{label}]",
                us_to_ffmpeg(clip.source_in_us),
                us_to_ffmpeg(out)
            ));
            audio_labels.push(format!("[{label}]"));
            audio_n += 1;
        }
    }
    parts.push(format!(
        "anullsrc=channel_layout=stereo:sample_rate={sample_rate},atrim=duration={},asetpts=PTS-STARTPTS[abase]",
        us_to_ffmpeg(duration_us)
    ));
    if audio_labels.is_empty() {
        parts.push("[abase]anull[aout]".into());
    } else {
        let count = audio_labels.len() + 1;
        parts.push(format!(
            "{}[abase]amix=inputs={count}:duration=longest:dropout_transition=0:normalize=0[aout]",
            audio_labels.join("")
        ));
    }

    let srt = to_srt(&episode.subtitles);
    let burn_subtitles = !episode.subtitles.is_empty() && tools::current().can_burn_subtitles;
    let video_out = if burn_subtitles { "[vburn]" } else { "[vout]" };
    if burn_subtitles {
        // The path is filled in when the SRT file exists. build_filter_with_subs replaces this token.
        parts.push("[vcat]subtitles='__VEDIA_SRT__'[vout]".into());
    } else {
        parts.push("[vcat]null[vout]".into());
    }
    let _ = video_out;

    Ok(ExportPlan {
        inputs,
        filter: parts.join(";"),
        duration_us,
        video_encoder: encoder,
        srt,
        burn_subtitles,
    })
}

fn scale_chain(width: u32, height: u32, rate: &str) -> String {
    format!(
        "scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={rate},format=yuv420p"
    )
}

fn push_file_input(inputs: &mut Vec<InputSpec>, path: &Path) -> usize {
    let key = path_arg(path);
    if let Some(index) = inputs.iter().position(|input| input.key == key) {
        return index;
    }
    push_input(inputs, key.clone(), vec!["-i".into(), key])
}

fn push_input(inputs: &mut Vec<InputSpec>, key: String, args: Vec<String>) -> usize {
    inputs.push(InputSpec { args, key });
    inputs.len() - 1
}

pub fn export_project(
    project: &Project,
    dir: &Path,
    output: &Path,
    runtime: Option<&ExportRuntime>,
) -> Result<ExportReport, VediaError> {
    fs::create_dir_all(dir.join("export")).map_err(|err| VediaError::io("创建导出目录", err))?;
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).map_err(|err| VediaError::io("创建导出目录", err))?;
    }
    let plan = build_export_plan(project, dir)?;
    let srt_path = output.with_extension("srt");
    if !plan.srt.trim().is_empty() {
        fs::write(&srt_path, &plan.srt).map_err(|err| VediaError::io("写出字幕", err))?;
    }
    let burn_path = dir
        .join("export")
        .join(format!("captions-{}.srt", project.id));
    if plan.burn_subtitles {
        fs::write(&burn_path, &plan.srt).map_err(|err| VediaError::io("写出字幕", err))?;
    }
    let tmp = output.with_file_name(format!(
        ".tmp-{}",
        output
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("export.mp4")
    ));
    let burned = if plan.burn_subtitles {
        match run_ffmpeg(&plan, &burn_path, &tmp, true, runtime) {
            Ok(()) => true,
            Err(err) if err.code == "export_cancelled" => return Err(err),
            Err(_) => {
                let _ = fs::remove_file(&tmp);
                run_ffmpeg(&plan, &burn_path, &tmp, false, runtime)?;
                false
            }
        }
    } else {
        run_ffmpeg(&plan, &burn_path, &tmp, false, runtime)?;
        false
    };
    fs::rename(&tmp, output).map_err(|err| VediaError::io("完成导出文件", err))?;
    let probe = probe::probe_file(output).ok();
    if let Some(runtime) = runtime {
        runtime.progress.store(1000, Ordering::Relaxed);
        runtime.pid.store(0, Ordering::Relaxed);
    }
    Ok(ExportReport {
        output_path: output.to_path_buf(),
        duration_us: probe.as_ref().and_then(|p| p.duration_us),
        width: probe.as_ref().and_then(|p| p.display_width.or(p.width)),
        height: probe.as_ref().and_then(|p| p.display_height.or(p.height)),
        video_codec: probe.as_ref().and_then(|p| p.video_codec.clone()),
        audio_codec: probe.as_ref().and_then(|p| p.audio_codec.clone()),
        frame_rate: probe.as_ref().and_then(|p| p.frame_rate.clone()),
        has_audio: probe.as_ref().is_some_and(|p| p.has_audio),
        burned_subtitles: burned,
        video_encoder: plan.video_encoder,
        sidecar_srt: if srt_path.is_file() {
            Some(srt_path)
        } else {
            None
        },
    })
}

fn run_ffmpeg(
    plan: &ExportPlan,
    srt_path: &Path,
    tmp: &Path,
    burn: bool,
    runtime: Option<&ExportRuntime>,
) -> Result<(), VediaError> {
    if let Some(runtime) = runtime {
        if runtime.cancel.load(Ordering::Relaxed) {
            return Err(VediaError::new("export_cancelled", "导出已取消。"));
        }
    }
    let filter = if burn {
        let escaped = escape_filter_path(&path_arg(srt_path));
        plan.filter.replace("__VEDIA_SRT__", &escaped)
    } else {
        plan.filter
            .replace("[vcat]subtitles='__VEDIA_SRT__'[vout]", "[vcat]null[vout]")
    };
    let mut args = vec![
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
    ];
    for input in &plan.inputs {
        args.extend(input.args.clone());
    }
    args.extend([
        "-filter_complex".into(),
        filter,
        "-map".into(),
        "[vout]".into(),
        "-map".into(),
        "[aout]".into(),
    ]);
    args.extend(video_codec_args(&plan.video_encoder));
    args.extend([
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "192k".into(),
        "-ar".into(),
        "48000".into(),
        "-ac".into(),
        "2".into(),
        "-movflags".into(),
        "+faststart".into(),
        "-progress".into(),
        "pipe:1".into(),
        path_arg(tmp),
    ]);
    let mut child = Command::new("ffmpeg")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                crate::error::missing_tool("ffmpeg")
            } else {
                VediaError::io("启动 ffmpeg", err)
            }
        })?;
    let pid = child.id();
    if let Some(runtime) = runtime {
        runtime.pid.store(pid, Ordering::Relaxed);
    }
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let cancel = runtime.map(|rt| Arc::clone(&rt.cancel));
    let progress = runtime.map(|rt| Arc::clone(&rt.progress));
    let duration = plan.duration_us.max(1);
    let progress_thread = std::thread::spawn(move || {
        let Some(stdout) = stdout else { return };
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if cancel
                .as_ref()
                .is_some_and(|flag| flag.load(Ordering::Relaxed))
            {
                let _ = Command::new("kill")
                    .args(["-TERM", &pid.to_string()])
                    .status();
            }
            if let Some(value) = line.strip_prefix("out_time_us=") {
                if let Ok(us) = value.trim().parse::<i64>() {
                    if let Some(slot) = &progress {
                        let frac =
                            ((us as f64 / duration as f64) * 1000.0).clamp(0.0, 999.0) as u32;
                        slot.store(frac, Ordering::Relaxed);
                    }
                }
            }
        }
    });
    let error_thread = std::thread::spawn(move || {
        let Some(stderr) = stderr else {
            return String::new();
        };
        let mut buf = String::new();
        let mut reader = BufReader::new(stderr);
        let _ = reader.read_to_string(&mut buf);
        buf
    });
    let status = child
        .wait()
        .map_err(|err| VediaError::io("等待 ffmpeg", err))?;
    let _ = progress_thread.join();
    let stderr_text = error_thread.join().unwrap_or_default();
    if let Some(runtime) = runtime {
        runtime.pid.store(0, Ordering::Relaxed);
        if runtime.cancel.load(Ordering::Relaxed) {
            let _ = fs::remove_file(tmp);
            return Err(VediaError::new(
                "export_cancelled",
                "导出已取消，没有留下半截成片。",
            ));
        }
    }
    if !status.success() {
        let _ = fs::remove_file(tmp);
        let detail = stderr_text.trim();
        let detail = if detail.chars().count() > 700 {
            detail
                .chars()
                .rev()
                .take(700)
                .collect::<String>()
                .chars()
                .rev()
                .collect()
        } else if detail.is_empty() {
            format!("ffmpeg 退出码 {}", status.code().unwrap_or(-1))
        } else {
            detail.to_string()
        };
        return Err(VediaError::new(
            "export_failed",
            format!("导出失败：{detail}"),
        ));
    }
    if !tmp.is_file() {
        return Err(VediaError::new("export_failed", "ffmpeg 没有写出文件。"));
    }
    Ok(())
}

fn video_codec_args(encoder: &str) -> Vec<String> {
    match encoder {
        "mpeg4" => vec![
            "-c:v".into(),
            "mpeg4".into(),
            "-q:v".into(),
            "3".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ],
        "libx264" | "libx265" => vec![
            "-c:v".into(),
            encoder.into(),
            "-preset".into(),
            "veryfast".into(),
            "-crf".into(),
            "20".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ],
        _ => vec![
            "-c:v".into(),
            encoder.into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ],
    }
}

fn escape_filter_path(path: &str) -> String {
    path.replace('\\', "\\\\")
        .replace(':', "\\:")
        .replace('\'', "\\'")
}
