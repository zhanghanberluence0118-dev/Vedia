//! Build every render from the same absolute cut and sample clocks. Batches
//! only change the origin of a local delay, never which frames get selected.
use super::{details::CameraAudio, sources::Sources, RenderRange};
use crate::{
    error::VediaError,
    model::{AssembledShot, Asset, AssetKind, BgmClip, Project, ProjectSettings, Take},
    timeutil::{ffmpeg_rate, parse_fps, us_to_ffmpeg},
};
use std::ops::Range;

pub(super) const INPUT_LIMIT: usize = 16;
const SHOT_LIMIT: usize = 32;
const PIXEL_LIMIT: u64 = 8 * 1920 * 1080;

/// ffmpeg has already removed the container start time. Keep the remaining
/// stream offset, including a camera track that starts after its sound.
/// 'end_frame=1' also retains a first frame beyond a very early out-point.
/// The fps filter holds that picture back to zero, including in still exports.
pub(super) fn picture_timing(end_us: i64, rate: &str, skip: i128, frames: i128) -> String {
    format!(
        "trim=end={}:end_frame=1,fps={rate}:start_time=0:eof_action=pass,tpad=stop_mode=clone:stop=-1,trim=start_frame={skip}:end_frame={},setpts=PTS-STARTPTS",
        us_to_ffmpeg(end_us), skip + frames
    )
}

struct Clip {
    offset: i64,
    skip: i128,
    frames: i128,
    original_audio: bool,
    voice_audio: bool,
}

pub(super) struct Plan<'a> {
    pub settings: &'a ProjectSettings,
    pub shots: Vec<AssembledShot>,
    episode_shots: Vec<AssembledShot>,
    clips: Vec<Clip>,
    pub music: Vec<(&'a BgmClip, &'a Asset, i64)>,
    pub rate: String,
    pub frames: i128,
    pub range: RenderRange,
    pub sources: Sources,
}

impl<'a> Plan<'a> {
    pub fn new(project: &'a Project, range: Option<RenderRange>) -> Result<Self, VediaError> {
        Self::build(project, range, false)
    }

    // A sound check shares the export's input selection and clock, without
    // requiring a silent/offline picture or a whole frame at the marks.
    pub fn for_mix(project: &'a Project, range: RenderRange) -> Result<Self, VediaError> {
        Self::build(project, Some(range), true)
    }

    fn build(
        project: &'a Project,
        range: Option<RenderRange>,
        audio_only: bool,
    ) -> Result<Self, VediaError> {
        let episode_shots = project.assemble_active_episode();
        let (mut shots, episode_us) =
            project.assemble_episode_range(range.map(|r| r.start_us..r.end_us));
        if episode_us == 0 {
            return Err(VediaError::new(
                "empty_episode",
                "当前集没有任何镜头，无法导出。",
            ));
        }
        let settings = &project.settings;
        let (num, den) = parse_fps(&settings.fps);
        let frame_at = |us: i64| {
            let denominator = i128::from(den) * 1_000_000;
            (i128::from(us) * i128::from(num) + denominator / 2) / denominator
        };
        let range = range.unwrap_or(RenderRange {
            start_us: 0,
            end_us: episode_us,
        });
        let RenderRange { start_us, end_us } = range;
        let frames = frame_at(end_us) - frame_at(start_us);
        if start_us < 0
            || end_us > episode_us
            || start_us >= end_us
            || (!audio_only && frames < 1)
            || episode_us == i64::MAX
        {
            return Err(VediaError::new(
                "bad_range",
                "导出范围无效，请在本集内至少选择一帧。",
            ));
        }
        let mut sources = Sources::default();
        let mut clips = Vec::with_capacity(shots.len());
        for shot in &mut shots {
            let source_start = shot.timeline_start_us;
            let source_end = source_start + shot.duration_us;
            let clip_start = source_start.max(start_us);
            let clip_end = source_end.min(end_us);
            let offset = clip_start - source_start;
            let skip = frame_at(clip_start) - frame_at(source_start);
            let frames = frame_at(clip_end) - frame_at(clip_start);
            if !audio_only && frames < 1 && source_start >= start_us && source_end <= end_us {
                return Err(VediaError::new(
                    "short_shot",
                    format!("「{}」在当前帧率下不足一帧。", shot.title),
                ));
            }
            // A marked boundary can include audio but no picture from the
            // first or last shot. Keep the samples and omit the empty cue.
            shot.timeline_start_us = clip_start - start_us;
            shot.duration_us = clip_end - clip_start;
            shot.subtitle_enabled &= frames > 0;

            let audible = |take: &Take| {
                !take.muted
                    && take.volume > 0.0
                    && take.trim_in_us.saturating_add(offset) < take.trim_out_us
            };
            let required_end = |take: &Take| {
                take.trim_in_us
                    .saturating_add(offset + shot.duration_us)
                    .min(take.trim_out_us)
            };
            let mut source_frame = skip;
            let picture = shot.picture_take.as_ref().filter(|take| {
                !audio_only
                    || (audible(take)
                        && shot
                            .picture_asset
                            .as_ref()
                            .is_none_or(|a| a.kind != AssetKind::Image && a.has_audio))
            });
            let original_audio = if let Some(take) = picture {
                source_frame += frame_at(take.trim_in_us.max(0));
                let asset = shot.picture_asset.as_ref().ok_or_else(|| {
                    VediaError::new("missing_file", format!("「{}」画面引用无效", shot.title))
                })?;
                if asset.kind != AssetKind::Image
                    && (take.trim_in_us < 0 || take.trim_out_us <= take.trim_in_us)
                {
                    return Err(super::incomplete_video());
                }
                let sound = asset.kind != AssetKind::Image && asset.has_audio && audible(take);
                let end = required_end(take);
                let through = [
                    if audio_only || frames == 0 { 0 } else { end },
                    if sound { end } else { 0 },
                ];
                if !sources.include(asset, through) {
                    return Err(VediaError::new(
                        "missing_file",
                        format!(
                            "镜头「{}」的素材文件不存在：{}",
                            shot.title, asset.source_path
                        ),
                    ));
                }
                sound
            } else {
                false
            };
            let voice = shot.voice_take.as_ref().filter(|take| audible(take));
            if let Some(take) = voice {
                sources.audio(shot.voice_asset.as_ref(), &shot.title, required_end(take))?;
            }
            clips.push(Clip {
                offset,
                skip: source_frame,
                frames,
                original_audio,
                voice_audio: voice.is_some(),
            });
        }
        let mut music = Vec::new();
        if let Some(ep) = project
            .active_episode()
            .filter(|ep| !ep.bgm_clips.is_empty())
        {
            let mut assets = std::collections::HashMap::with_capacity(project.assets.len());
            for asset in &project.assets {
                assets.entry(asset.id.as_str()).or_insert(asset);
            }
            for bgm in &ep.bgm_clips {
                let duration = bgm.duration_us(episode_us);
                if !bgm.muted
                    && bgm.volume > 0.0
                    && duration > 0
                    && bgm.timeline_start_us < end_us
                    && bgm.timeline_start_us + duration > start_us
                {
                    let through = bgm
                        .trim_in_us
                        .saturating_add(duration.min(end_us - bgm.timeline_start_us));
                    let source = assets.get(bgm.asset_id.as_str()).copied();
                    let asset = sources.audio(source, &bgm.label, through)?;
                    music.push((bgm, asset, duration));
                }
            }
        }
        Ok(Self {
            settings,
            shots,
            episode_shots,
            clips,
            music,
            rate: ffmpeg_rate(&settings.fps),
            frames,
            range,
            sources,
        })
    }

    pub fn duration(&self) -> i64 {
        self.range.end_us - self.range.start_us
    }

    fn sample_at(&self, us: i64) -> i128 {
        // Round on the episode clock *before* subtracting the origin. A
        // cue that began before the in-point has a negative sample index.
        let absolute = |time: i64| {
            (i128::from(time.max(0)) * i128::from(self.settings.audio_sample_rate) + 500_000)
                / 1_000_000
        };
        absolute(us + self.range.start_us) - absolute(self.range.start_us)
    }

    pub fn samples(&self) -> i128 {
        self.sample_at(self.duration())
    }

    pub fn batch_samples(&self, batch: &Range<usize>) -> i128 {
        let last = &self.shots[batch.end - 1];
        self.sample_at(last.timeline_start_us + last.duration_us)
            - self.sample_at(self.shots[batch.start].timeline_start_us)
    }

    pub fn first_video(&self) -> Option<&super::details::Details> {
        self.clips
            .iter()
            .position(|clip| clip.frames > 0)
            .and_then(|index| self.shots[index].picture_asset.as_ref())
            .filter(|asset| asset.kind == AssetKind::Video)
            .and_then(|asset| self.sources.details(asset))
    }

    pub fn has_clip_audio(&self) -> bool {
        self.clips
            .iter()
            .any(|clip| clip.original_audio || clip.voice_audio)
    }

    // Bound independently opened demuxers, simultaneous decoder buffers and
    // filter graph size. An isolated 4K+ clip still gets a batch of its own.
    pub fn batches(&self) -> Vec<Range<usize>> {
        let mut batches = Vec::new();
        let (mut first, mut inputs, mut pixels) = (0, 0, 0u64);
        let canvas = u64::from(self.settings.width) * u64::from(self.settings.height);
        let mut end = 0;
        while end < self.clips.len() {
            // A partial first or last clip may carry just a few samples.
            // Budget it with its nearest picture so even a full batch has
            // room for that extra audio and no producer has an empty graph.
            let start = end;
            while self.clips[end].frames == 0 {
                end += 1;
            }
            end += 1;
            if end + 1 == self.clips.len() && self.clips[end].frames == 0 {
                end += 1;
            }
            let mut slots = 0;
            let mut area = 0u64;
            for i in start..end {
                let picture = self.shots[i].picture_asset.as_ref();
                let clip = &self.clips[i];
                slots += usize::from(clip.voice_audio)
                    + usize::from(clip.original_audio || (picture.is_some() && clip.frames > 0));
                if clip.frames > 0 {
                    let source = picture
                        .and_then(|p| Some(u64::from(p.width?) * u64::from(p.height?)))
                        .unwrap_or(0);
                    area = area.saturating_add(canvas.max(source));
                }
            }
            let dissolve_across = start > first
                && self.shots[start - 1]
                    .transition_out
                    .as_ref()
                    .and_then(crate::model::ShotTransition::resolved)
                    .is_some();
            if start > first
                && !dissolve_across
                && (inputs + slots > INPUT_LIMIT
                    || pixels.saturating_add(area) > PIXEL_LIMIT
                    || end - first > SHOT_LIMIT)
            {
                batches.push(first..start);
                first = start;
                inputs = 0;
                pixels = 0;
            }
            pixels = pixels.saturating_add(area);
            inputs += slots;
        }
        batches.push(first..self.shots.len());
        batches
    }

    // With no pictures or source scaling, only the number of active
    // decoders bounds each batch. A short selection may contain zero
    // video frames and still have a valid audio sample range.
    pub fn sound_batches(&self) -> Vec<Range<usize>> {
        let (mut first, mut count) = (0, 0);
        let mut batches = Vec::new();
        for (i, clip) in self.clips.iter().enumerate() {
            let slots = usize::from(clip.original_audio) + usize::from(clip.voice_audio);
            if count + slots > INPUT_LIMIT {
                batches.push(first..i);
                first = i;
                count = 0;
            }
            count += slots;
        }
        batches.push(first..self.clips.len());
        batches
    }

    pub fn pictures(&self, batch: Range<usize>) -> Graph {
        self.tracks(batch, Graph::default())
    }

    pub fn sound(&self, batch: Range<usize>) -> Graph {
        self.tracks(batch, Graph::audio_only())
    }

    fn tracks(&self, batch: Range<usize>, mut graph: Graph) -> Graph {
        let mut pictures = Vec::new();
        let pictured = batch.clone();
        let first_sample = self.sample_at(self.shots[batch.start].timeline_start_us);
        let ProjectSettings {
            width,
            height,
            audio_sample_rate,
            ..
        } = self.settings;
        let rate = &self.rate;
        // Every producer shares the first visible picture's YUV matrix
        // and range. Otherwise a later batch can choose its own defaults.
        let conversion = self
            .first_video()
            .map_or("", |video| video.scale_options.as_str());
        let canvas = super::geometry::canvas(*width, *height, conversion);
        let scale = format!("{canvas},format=yuv420p");
        for i in batch {
            let shot = &self.shots[i];
            let clip = &self.clips[i];
            let frames = if graph.audio_only { 0 } else { clip.frames };
            let skip = clip.skip;
            let start = self.sample_at(shot.timeline_start_us);
            let samples = self.sample_at(shot.timeline_start_us + shot.duration_us) - start;
            let delay = start - first_sample;
            let take_audio = |input: usize, take: &Take, camera: Option<CameraAudio>| {
                // Resample from the same original trim as the full edit.
                // Starting a fresh resampler at the mark changes its phase.
                let from = start - self.sample_at(shot.timeline_start_us - clip.offset);
                let to = from + samples;
                let end = camera.map_or(take.trim_out_us, |clock| clock.end(take.trim_out_us));
                let timing = camera.map_or_else(
                    || format!("asetpts=PTS-STARTPTS,aresample={audio_sample_rate}"),
                    |clock| clock.filters(take.trim_in_us, *audio_sample_rate),
                );
                format!(
                    "[{input}:a:0]atrim=start={}:end={},volume={:.6},{timing},aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=start_sample={from}:end_sample={to},asetpts=PTS-STARTPTS,adelay={delay}S:all=1",
                    us_to_ffmpeg(take.trim_in_us), us_to_ffmpeg(end), take.volume
                )
            };
            let video = format!("[v{i}]");
            if let (Some(take), Some(asset)) = (&shot.picture_take, &shot.picture_asset) {
                if asset.kind == AssetKind::Image && frames > 0 {
                    let input = graph.input(vec![
                        "-loop".into(),
                        "1".into(),
                        "-framerate".into(),
                        rate.clone(),
                        "-i".into(),
                        asset.source_path.clone(),
                    ]);
                    // A JPEG or PNG print density isn't a movie pixel ratio.
                    graph.filters.push(format!(
                        "[{input}:v:0]setsar=1,{scale},trim=end_frame={frames},setpts=PTS-STARTPTS{video}"
                    ));
                } else if asset.kind != AssetKind::Image && (frames > 0 || clip.original_audio) {
                    let input = graph.file(&asset.source_path);
                    if frames > 0 {
                        // Convert from the source origin before cutting. A VFR
                        // frame can start before the mark and remain visible
                        // throughout the entire selected interval.
                        let timing = picture_timing(take.trim_out_us, rate, skip, frames);
                        graph
                            .filters
                            .push(format!("[{input}:V:0]{timing},{scale}{video}"));
                    }
                    if clip.original_audio {
                        let camera = self
                            .sources
                            .details(asset)
                            .and_then(|info| info.camera_audio);
                        graph.audio(take_audio(input, take, camera));
                    }
                }
            } else if frames > 0 {
                graph.filters.push(format!(
                    "color=c=black:s={width}x{height}:r={rate},trim=end_frame={frames},setsar=1,format=yuv420p{video}"
                ));
            }
            if frames > 0 {
                pictures.push(video);
            }
            if clip.voice_audio {
                if let (Some(take), Some(asset)) = (&shot.voice_take, &shot.voice_asset) {
                    let input = graph.file(&asset.source_path);
                    graph.audio(take_audio(input, take, None));
                }
            }
        }
        if graph.audio_only {
            return graph;
        }
        // Single-frame concat inputs have no PTS interval. Use their known
        // output order, otherwise the CFR muxer drops consecutive short cuts.
        let (num, den) = parse_fps(&self.settings.fps);
        self.join_pictures(&mut graph, &pictures, pictured, num, den);
        graph
    }

    fn join_pictures(
        &self,
        graph: &mut Graph,
        pictures: &[String],
        batch: Range<usize>,
        num: i64,
        den: i64,
    ) {
        if pictures.len() <= 1 {
            if let Some(label) = pictures.first() {
                graph
                    .filters
                    .push(format!("{label}settb=expr={den}/{num},setpts=N[vout]"));
            }
            return;
        }
        let pictured: Vec<usize> = batch
            .clone()
            .filter(|&i| self.clips[i].frames > 0)
            .collect();
        let mut current = pictures[0].clone();
        for (offset, pair) in pictured.windows(2).enumerate() {
            let left = pair[0];
            let right = pair[1];
            let next = pictures[offset + 1].clone();
            let transition = self.shots[left].transition_out.as_ref().and_then(|item| {
                super::finish::clamp_transition(
                    &item.kind,
                    item.duration_us,
                    self.shots[left].duration_us,
                    self.shots[right].duration_us,
                )
            });
            // Only dissolve across a real cut that still belongs to both
            // visible shots. Range clips keep the original cut clock.
            let consecutive = right == left + 1;
            if let (Some((kind, duration_us)), true) = (transition, consecutive) {
                let half = super::finish::half_frames(duration_us, num, den);
                let left_frames = self.clips[left].frames;
                if half > 0 && left_frames > i128::from(half) {
                    let fade = if kind == "fade_black" {
                        "fadeblack"
                    } else {
                        "fade"
                    };
                    let seconds = (half * 2) as f64 * den as f64 / num as f64;
                    let offset_s =
                        (left_frames - i128::from(half)) as f64 * den as f64 / num as f64;
                    let padded_left = format!("[vp{offset}l]");
                    let padded_right = format!("[vp{offset}r]");
                    let joined = format!("[vx{offset}]");
                    graph.filters.push(format!(
                        "{current}tpad=stop_mode=clone:stop={half}{padded_left}"
                    ));
                    graph.filters.push(format!(
                        "{next}tpad=start_mode=clone:start={half}{padded_right}"
                    ));
                    graph.filters.push(format!(
                        "{padded_left}{padded_right}xfade=transition={fade}:duration={seconds:.6}:offset={offset_s:.6}{joined}"
                    ));
                    current = joined;
                    continue;
                }
            }
            let joined = format!("[vc{offset}]");
            graph
                .filters
                .push(format!("{current}{next}concat=n=2:v=1:a=0{joined}"));
            current = joined;
        }
        graph
            .filters
            .push(format!("{current}settb=expr={den}/{num},setpts=N[vout]"));
    }

    pub fn add_music(&self, graph: &mut Graph, tracks: Range<usize>) {
        let RenderRange { start_us, end_us } = self.range;
        let sample_rate = self.settings.audio_sample_rate;
        for &(bgm, asset, duration) in &self.music[tracks] {
            let input = graph.file(&asset.source_path);
            let start = self.sample_at(bgm.timeline_start_us - start_us);
            let delay = start.max(0);
            let (head, tail) = bgm.fades(duration);
            let mut ramps = String::new();
            if head > 0 {
                ramps.push_str(&format!(",afade=t=in:st=0:d={}", us_to_ffmpeg(head)));
            }
            if tail > 0 {
                ramps.push_str(&format!(
                    ",afade=t=out:st={}:d={}",
                    us_to_ffmpeg(duration - tail),
                    us_to_ffmpeg(tail)
                ));
            }
            // Apply ramps before clipping so a marked section never restarts
            // its original fade or moves the music cue to a batch boundary.
            let from = (-start).max(0);
            let to =
                self.sample_at((bgm.timeline_start_us + duration).min(end_us) - start_us) - start;
            ramps.push_str(&format!(
                ",atrim=start_sample={from}:end_sample={to},asetpts=PTS-STARTPTS"
            ));
            graph.music(format!(
                "[{input}:a:0]atrim=start={}:end={},asetpts=PTS-STARTPTS,volume={:.6},aresample={sample_rate},aformat=sample_fmts=fltp:channel_layouts=stereo{ramps},adelay={delay}S:all=1",
                us_to_ffmpeg(bgm.trim_in_us), us_to_ffmpeg(bgm.trim_in_us + duration), bgm.volume
            ));
        }
    }

    pub fn finish_audio(&self, graph: &mut Graph, samples: i128, base_input: Option<usize>) {
        self.finish_audio_master(graph, samples, base_input, false);
    }

    pub fn finish_audio_master(
        &self,
        graph: &mut Graph,
        samples: i128,
        base_input: Option<usize>,
        master: bool,
    ) {
        let sample_rate = self.settings.audio_sample_rate;
        let base = match base_input {
            Some(input) => format!("[{input}:a:0]aformat=sample_fmts=fltp:channel_layouts=stereo"),
            None => format!("anullsrc=channel_layout=stereo:sample_rate={sample_rate}"),
        };
        graph.filters.push(format!(
            "{base},atrim=end_sample={samples},asetpts=N/SR/TB[abase]"
        ));
        let mix = |graph: &mut Graph, base: &str, labels: &[String], out: &str| {
            if labels.is_empty() {
                graph.filters.push(format!("{base}anull{out}"));
            } else {
                graph.filters.push(format!(
                    "{base}{}amix=inputs={}:duration=first:dropout_transition=0:normalize=0{out}",
                    labels.join(""),
                    labels.len() + 1
                ));
            }
        };
        let dialogue_labels = graph.audio_labels.clone();
        let music_labels = graph.music_labels.clone();
        mix(graph, "[abase]", &dialogue_labels, "[dialogue]");
        if music_labels.is_empty() {
            graph.filters.push("[dialogue]anull[amixed]".into());
        } else {
            graph.filters.push(format!(
                "anullsrc=channel_layout=stereo:sample_rate={sample_rate},atrim=end_sample={samples},asetpts=N/SR/TB[musicbase]"
            ));
            graph.filters.push(format!(
                "[musicbase]{}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[musicraw]",
                music_labels.join(""),
                music_labels.len() + 1
            ));
            if master && self.settings.music_ducking {
                let windows = super::finish::duck_windows(&self.episode_shots);
                let expr = super::finish::duck_volume(
                    &windows,
                    self.range.start_us,
                    self.settings.ducking_depth(),
                );
                graph
                    .filters
                    .push(format!("[musicraw]volume='{expr}':eval=frame[music]"));
            } else {
                graph.filters.push("[musicraw]anull[music]".into());
            }
            graph.filters.push(
                "[dialogue][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[amixed]"
                    .into(),
            );
        }
        if master {
            if let Some(filter) = super::finish::loudnorm_filter(self.settings, samples) {
                graph
                    .filters
                    .push(format!("[amixed]{filter}[aout]"));
            } else {
                graph.filters.push("[amixed]anull[aout]".into());
            }
        } else {
            graph.filters.push("[amixed]anull[aout]".into());
        }
    }
}

#[derive(Default)]
pub(super) struct Graph {
    audio_only: bool,
    inputs: Vec<Vec<String>>,
    filters: Vec<String>,
    audio_labels: Vec<String>,
    music_labels: Vec<String>,
}

impl Graph {
    pub fn audio_only() -> Self {
        Self {
            audio_only: true,
            ..Self::default()
        }
    }

    pub fn input(&mut self, args: Vec<String>) -> usize {
        let id = self.inputs.len();
        self.inputs.push(args);
        id
    }

    pub fn file(&mut self, path: &str) -> usize {
        if self.audio_only {
            // Do not open video decoders, playlists or nested URLs for
            // audio inspection. The previous mix, if any, uses pipe:0.
            return self.input(vec![
                "-protocol_whitelist".into(),
                "file".into(),
                "-format_whitelist".into(),
                "mov,matroska,webm,avi,wav,flac,mp3,aac,ogg".into(),
                "-vn".into(),
                "-sn".into(),
                "-dn".into(),
                "-i".into(),
                path.to_owned(),
            ]);
        }
        self.input(vec!["-i".into(), path.to_owned()])
    }

    fn audio(&mut self, filter: String) {
        let label = format!("[a{}]", self.audio_labels.len());
        self.filters.push(format!("{filter}{label}"));
        self.audio_labels.push(label);
    }

    fn music(&mut self, filter: String) {
        let label = format!("[m{}]", self.music_labels.len());
        self.filters.push(format!("{filter}{label}"));
        self.music_labels.push(label);
    }

    pub fn input_count(&self) -> usize {
        self.inputs.len()
    }

    pub fn append_to(self, args: &mut Vec<String>, bounded: bool) -> Option<String> {
        let limit_threads = bounded || self.inputs.len() >= 4;
        if limit_threads {
            args.extend(["-filter_complex_threads".into(), "1".into()]);
        }
        for input in self.inputs {
            if limit_threads {
                args.extend(["-threads".into(), "1".into()]);
            }
            args.extend(input);
        }
        let graph = self.filters.join(";");
        if graph.len() >= 48 * 1024 {
            args.extend(["-filter_complex_script".into(), "pipe:0".into()]);
            Some(graph)
        } else {
            args.extend(["-filter_complex".into(), graph]);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Shot;

    #[test]
    fn range_assembly_matches_full_cut_on_both_sides_of_every_boundary() {
        use serde_json::{json, to_value};
        let mut project = Project::new("选段", "16:9", "30000/1001");
        for (id, kind) in [
            ("still", AssetKind::Image),
            ("line", AssetKind::Audio),
            ("film", AssetKind::Video),
        ] {
            project.assets.push(Asset {
                id: id.into(),
                file_name: id.into(),
                source_path: format!("media/{id}"),
                kind,
                duration_us: 3_000_000,
                width: None,
                height: None,
                has_audio: kind != AssetKind::Image,
                thumbnail_path: None,
            });
        }
        let take = |id: &str, asset: &str, start: i64, end: i64| -> Take {
            serde_json::from_value(json!({
                "id":id,"asset_id":asset,"label":id,"created_at":"",
                "trim_in_us":start,"trim_out_us":end
            }))
            .unwrap()
        };
        let mut still = Shot::new(1, "画面比台词短");
        still.active_picture_id = Some("V2".into());
        still.active_voice_id = Some("line1".into());
        still.picture_takes = vec![
            take("V1", "film", 0, 1_100_000),
            take("V2", "still", 15_000, 648_333),
        ];
        still.voice_takes.push(take("line1", "line", 0, 900_000));
        let mut voice = Shot::new(2, "短配音");
        voice.active_voice_id = Some("line2".into());
        voice
            .voice_takes
            .push(take("line2", "line", 70_001, 105_000));
        let mut blank = Shot::new(3, "占位");
        blank.fallback_duration_us = 40_000;
        let mut film = Shot::new(4, "视频");
        film.active_picture_id = Some("V3".into());
        film.picture_takes
            .push(take("V3", "film", 120_000, 573_499));
        project.episodes[0].scenes[0].shots = vec![still, voice, blank, film];

        let full = project.assemble_active_episode();
        let total = 1_686_832;
        assert_eq!(
            full.iter().map(|s| s.duration_us).collect::<Vec<_>>(),
            [633_333, 100_000, 500_000, 453_499]
        );
        assert_eq!(full[0].picture_asset.as_ref().unwrap().id, "still");
        assert!(full[1].picture_asset.is_none());
        let marks = [
            0,
            1,
            33_367,
            633_332,
            633_333,
            633_334,
            733_333,
            1_233_333,
            total - 1,
            total,
        ];
        for start in marks {
            for end in marks {
                let expected: Vec<_> = full
                    .iter()
                    .filter(|shot| {
                        start < end
                            && shot.timeline_start_us < end
                            && shot.timeline_start_us + shot.duration_us > start
                    })
                    .collect();
                let (actual, length) = project.assemble_episode_range(Some(start..end));
                assert_eq!(length, total);
                assert_eq!(
                    to_value(actual).unwrap(),
                    to_value(expected).unwrap(),
                    "{start}..{end}"
                );
            }
        }
        for (start_us, end_us) in [
            (0, 0),
            (0, 1),
            (5, 5),
            (total, total),
            (total, 0),
            (0, total + 1),
            (-1, 100_000),
        ] {
            let error = Plan::new(&project, Some(RenderRange { start_us, end_us }))
                .err()
                .unwrap();
            assert_eq!(error.code, "bad_range");
        }
        // Re-linking creates a new index even if the version IDs don't change.
        project.assets[0].source_path = "media/relinked.png".into();
        let (edited, _) = project.assemble_episode_range(Some(0..1));
        assert_eq!(
            edited[0].picture_asset.as_ref().unwrap().source_path,
            "media/relinked.png"
        );
    }

    #[test]
    fn batches_keep_partial_edges_with_a_picture_and_share_the_sample_grid() {
        let mut project = Project::new("边界", "16:9", "30000/1001");
        project.settings.width = 320;
        project.settings.height = 180;
        project.settings.audio_sample_rate = 44_100;
        project.episodes[0].scenes[0].shots = (0..65)
            .map(|i| {
                let mut shot = Shot::new(i + 1, "黑场");
                shot.fallback_duration_us = 500_513;
                shot
            })
            .collect();
        // The first and last shots have audio time but no whole video frame.
        let range = RenderRange {
            start_us: 500_512,
            end_us: 500_513 * 64 + 1,
        };
        let plan = Plan::new(&project, Some(range)).unwrap();
        assert_eq!(plan.clips[0].frames, 0);
        assert_eq!(plan.clips[64].frames, 0);
        let batches = plan.batches();
        assert_eq!(batches, [0..32, 32..63, 63..65]);
        assert_eq!(
            batches.iter().map(|b| plan.batch_samples(b)).sum::<i128>(),
            plan.samples()
        );
        // A 4K canvas fits only two picture buffers in this batch budget.
        project.settings.width = 3840;
        project.settings.height = 2160;
        let large = Plan::new(&project, Some(range)).unwrap();
        let batches = large.batches();
        assert_eq!(batches[0], 0..3);
        assert_eq!(batches.last(), Some(&(63..65)));
        assert_eq!(batches.len(), 32);
    }
}
