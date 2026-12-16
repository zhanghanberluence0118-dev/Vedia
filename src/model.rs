use crate::error::VediaError;
use crate::source::AssetSource;
use crate::timeutil::{self, TIMEBASE};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Component, Path};

pub const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Project {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    /// All `*_us` fields are integer microseconds. `timebase` is `1000000/1`.
    pub timebase: String,
    pub settings: ProjectSettings,
    pub assets: Vec<Asset>,
    pub episodes: Vec<Episode>,
    pub active_episode_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProjectSettings {
    pub width: u32,
    pub height: u32,
    pub aspect: String,
    pub fps: String,
    pub audio_sample_rate: u32,
    pub audio_channels: u16,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    Video,
    Audio,
    Image,
    Subtitle,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Asset {
    pub id: String,
    /// Path relative to the project directory. The original user path is not kept.
    pub relative_path: String,
    pub original_name: String,
    pub kind: AssetKind,
    pub sha256: String,
    pub bytes: u64,
    pub source: AssetSource,
    /// Reserved. Phase 1 writes null and never contacts a provider.
    pub external_provider: Option<String>,
    pub external_job_id: Option<String>,
    pub external_asset_id: Option<String>,
    pub probe: Option<ProbeSummary>,
    pub derived: DerivedFiles,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProbeSummary {
    pub container: String,
    pub duration_us: Option<i64>,
    pub has_video: bool,
    pub has_audio: bool,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub display_width: Option<u32>,
    pub display_height: Option<u32>,
    pub frame_rate: Option<String>,
    pub avg_frame_rate: Option<String>,
    pub r_frame_rate: Option<String>,
    pub is_variable_frame_rate: bool,
    pub rotation_degrees: i32,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u16>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DerivedStatus {
    Pending,
    Ready,
    Failed,
    NotApplicable,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DerivedFiles {
    pub thumbnail: Option<String>,
    pub thumbnail_status: DerivedStatus,
    pub thumbnail_error: Option<String>,
    pub waveform: Option<String>,
    pub waveform_status: DerivedStatus,
    pub waveform_error: Option<String>,
    pub proxy: Option<String>,
    pub proxy_status: DerivedStatus,
    pub proxy_error: Option<String>,
    /// Coarse preview frames written while the proxy is still encoding.
    /// `strip_step_us` is the spacing; frame `i` is at `i * strip_step_us`.
    #[serde(default)]
    pub strip_count: u32,
    #[serde(default)]
    pub strip_step_us: i64,
}

impl Default for DerivedFiles {
    fn default() -> Self {
        Self {
            thumbnail: None,
            thumbnail_status: DerivedStatus::NotApplicable,
            thumbnail_error: None,
            waveform: None,
            waveform_status: DerivedStatus::NotApplicable,
            waveform_error: None,
            proxy: None,
            proxy_status: DerivedStatus::NotApplicable,
            proxy_error: None,
            strip_count: 0,
            strip_step_us: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Episode {
    pub id: String,
    pub number: u32,
    pub title: String,
    pub scenes: Vec<Scene>,
    pub tracks: Vec<Track>,
    pub subtitles: Vec<SubtitleCue>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Scene {
    pub id: String,
    pub number: u32,
    pub description: String,
    pub shots: Vec<Shot>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AudioMode {
    /// Voice / narration. Picture original audio is not placed.
    Narration,
    /// Picture original audio only.
    Original,
    /// Voice and original audio together.
    Mixed,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DurationStatus {
    Ok,
    NeedsConfirm,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Shot {
    pub id: String,
    pub number: u32,
    pub title: String,
    pub picture_description: String,
    pub dialogue_text: String,
    pub audio_mode: AudioMode,
    pub duration_locked: bool,
    pub manual_duration_us: Option<i64>,
    pub duration_status: DurationStatus,
    pub duration_warning: Option<String>,
    /// User looked at a picture/voice length mismatch and chose to keep it.
    /// Cleared when the slot versions change. Missing in older files means false.
    #[serde(default)]
    pub duration_acknowledged: bool,
    pub slots: ShotSlots,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShotSlots {
    pub picture: Slot,
    pub voice: Slot,
    pub original: Slot,
}

impl Default for ShotSlots {
    fn default() -> Self {
        Self {
            picture: Slot::default(),
            voice: Slot::default(),
            original: Slot::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Slot {
    pub versions: Vec<AssetVersion>,
    pub current_version_id: Option<String>,
}

impl Default for Slot {
    fn default() -> Self {
        Self {
            versions: Vec::new(),
            current_version_id: None,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SlotName {
    Picture,
    Voice,
    Original,
}

impl SlotName {
    pub fn parse(text: &str) -> Result<Self, VediaError> {
        match text {
            "picture" => Ok(Self::Picture),
            "voice" => Ok(Self::Voice),
            "original" => Ok(Self::Original),
            _ => Err(VediaError::new(
                "invalid_slot",
                "槽位只能是 picture（画面）、voice（配音）或 original（原声）。字幕不在镜头槽位里。",
            )),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AssetVersion {
    pub id: String,
    pub asset_id: String,
    pub label: String,
    pub source_in_us: i64,
    pub source_out_us: Option<i64>,
    pub created_at: String,
    pub note: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum TrackKind {
    Picture,
    Voice,
    Original,
    SoundEffect,
    Music,
}

impl TrackKind {
    pub fn parse(text: &str) -> Result<Self, VediaError> {
        match text {
            "picture" => Ok(Self::Picture),
            "voice" => Ok(Self::Voice),
            "original" => Ok(Self::Original),
            "sound_effect" => Ok(Self::SoundEffect),
            "music" => Ok(Self::Music),
            _ => Err(VediaError::new(
                "invalid_track",
                "轨道只能是画面、配音、原声、音效或音乐。字幕是集上的独立字幕轨。",
            )),
        }
    }

    pub fn is_audio(self) -> bool {
        !matches!(self, Self::Picture)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Track {
    pub id: String,
    pub kind: TrackKind,
    pub name: String,
    pub clips: Vec<Clip>,
    pub muted: bool,
    pub locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Clip {
    pub id: String,
    pub asset_id: Option<String>,
    pub shot_id: Option<String>,
    pub version_id: Option<String>,
    /// When set, this audio clip follows the picture clip (trim, move, delete).
    pub sync_picture_clip_id: Option<String>,
    pub source_in_us: i64,
    pub source_out_us: i64,
    pub timeline_start_us: i64,
    pub timeline_duration_us: i64,
    pub hold_last_frame: bool,
    pub enabled: bool,
    pub label: String,
    /// `black` is a generated gap for a shot that has no picture yet.
    pub generated: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SubtitleCue {
    pub id: String,
    pub start_us: i64,
    pub end_us: i64,
    pub text: String,
    pub shot_id: Option<String>,
    /// When set with `shot_id`, the cue stays with that shot's picture.
    /// Editing the cue's own in or out point clears it.
    #[serde(default)]
    pub follows_shot: bool,
}

impl Project {
    pub fn asset(&self, id: &str) -> Result<&Asset, VediaError> {
        self.assets
            .iter()
            .find(|a| a.id == id)
            .ok_or_else(|| VediaError::new("not_found", "素材不存在"))
    }

    pub fn asset_mut(&mut self, id: &str) -> Result<&mut Asset, VediaError> {
        self.assets
            .iter_mut()
            .find(|a| a.id == id)
            .ok_or_else(|| VediaError::new("not_found", "素材不存在"))
    }

    pub fn active_index(&self) -> Result<usize, VediaError> {
        let id = self
            .active_episode_id
            .as_deref()
            .ok_or_else(|| VediaError::new("no_episode", "还没有集"))?;
        self.episodes
            .iter()
            .position(|e| e.id == id)
            .ok_or_else(|| VediaError::new("not_found", "当前集不存在"))
    }

    pub fn shot_location(&self, shot_id: &str) -> Result<(usize, usize, usize), VediaError> {
        for (ei, episode) in self.episodes.iter().enumerate() {
            for (si, scene) in episode.scenes.iter().enumerate() {
                if let Some(hi) = scene.shots.iter().position(|s| s.id == shot_id) {
                    return Ok((ei, si, hi));
                }
            }
        }
        Err(VediaError::new("not_found", "镜头不存在"))
    }

    pub fn shot(&self, shot_id: &str) -> Result<&Shot, VediaError> {
        let (e, s, h) = self.shot_location(shot_id)?;
        Ok(&self.episodes[e].scenes[s].shots[h])
    }

    pub fn shot_mut(&mut self, shot_id: &str) -> Result<&mut Shot, VediaError> {
        let (e, s, h) = self.shot_location(shot_id)?;
        Ok(&mut self.episodes[e].scenes[s].shots[h])
    }

    pub fn scene_location(&self, scene_id: &str) -> Result<(usize, usize), VediaError> {
        for (ei, episode) in self.episodes.iter().enumerate() {
            if let Some(si) = episode.scenes.iter().position(|s| s.id == scene_id) {
                return Ok((ei, si));
            }
        }
        Err(VediaError::new("not_found", "场不存在"))
    }
}

impl Shot {
    pub fn slot(&self, name: SlotName) -> &Slot {
        match name {
            SlotName::Picture => &self.slots.picture,
            SlotName::Voice => &self.slots.voice,
            SlotName::Original => &self.slots.original,
        }
    }

    pub fn slot_mut(&mut self, name: SlotName) -> &mut Slot {
        match name {
            SlotName::Picture => &mut self.slots.picture,
            SlotName::Voice => &mut self.slots.voice,
            SlotName::Original => &mut self.slots.original,
        }
    }
}

impl Slot {
    pub fn current(&self) -> Option<&AssetVersion> {
        let id = self.current_version_id.as_deref()?;
        self.versions.iter().find(|v| v.id == id)
    }
}

impl Episode {
    pub fn track(&self, kind: TrackKind) -> Result<&Track, VediaError> {
        self.tracks
            .iter()
            .find(|t| t.kind == kind)
            .ok_or_else(|| VediaError::new("not_found", "轨道不存在"))
    }

    pub fn track_mut(&mut self, kind: TrackKind) -> Result<&mut Track, VediaError> {
        self.tracks
            .iter_mut()
            .find(|t| t.kind == kind)
            .ok_or_else(|| VediaError::new("not_found", "轨道不存在"))
    }
}

pub fn apply_aspect(settings: &mut ProjectSettings, aspect: &str) -> Result<(), VediaError> {
    let (w, h, label) = match aspect {
        "9:16" => (1080, 1920, "9:16"),
        "16:9" => (1920, 1080, "16:9"),
        "1:1" => (1080, 1080, "1:1"),
        _ => {
            return Err(VediaError::new(
                "invalid_aspect",
                "画幅只支持 9:16、16:9 和 1:1",
            ))
        }
    };
    settings.width = w;
    settings.height = h;
    settings.aspect = label.to_string();
    Ok(())
}

pub fn apply_fps(settings: &mut ProjectSettings, fps: &str) -> Result<(), VediaError> {
    match fps {
        "24/1" | "25/1" | "30/1" | "30000/1001" => {
            settings.fps = fps.to_string();
            Ok(())
        }
        _ => Err(VediaError::new(
            "invalid_fps",
            "帧率只支持 24/1、25/1、30/1 和 30000/1001",
        )),
    }
}

pub fn new_track(kind: TrackKind, name: &str) -> Track {
    Track {
        id: timeutil::new_id(),
        kind,
        name: name.to_string(),
        clips: Vec::new(),
        muted: false,
        locked: false,
    }
}

pub fn default_tracks() -> Vec<Track> {
    vec![
        new_track(TrackKind::Picture, "画面"),
        new_track(TrackKind::Voice, "配音"),
        new_track(TrackKind::Original, "原声"),
        new_track(TrackKind::SoundEffect, "音效"),
        new_track(TrackKind::Music, "音乐"),
    ]
}

pub fn new_scene(number: u32, description: &str) -> Scene {
    Scene {
        id: timeutil::new_id(),
        number,
        description: description.to_string(),
        shots: Vec::new(),
    }
}

pub fn new_shot(number: u32, title: &str) -> Shot {
    Shot {
        id: timeutil::new_id(),
        number,
        title: title.to_string(),
        picture_description: String::new(),
        dialogue_text: String::new(),
        audio_mode: AudioMode::Narration,
        duration_locked: false,
        manual_duration_us: None,
        duration_status: DurationStatus::Ok,
        duration_warning: None,
        duration_acknowledged: false,
        slots: ShotSlots::default(),
    }
}

pub fn new_episode(number: u32, title: &str) -> Episode {
    Episode {
        id: timeutil::new_id(),
        number,
        title: title.to_string(),
        scenes: vec![new_scene(1, "第 1 场")],
        tracks: default_tracks(),
        subtitles: Vec::new(),
    }
}

pub fn asset_duration_us(asset: &Asset) -> Option<i64> {
    if asset.kind == AssetKind::Image {
        return None;
    }
    asset.probe.as_ref().and_then(|p| p.duration_us)
}

pub fn safe_relative(rel: &str) -> Result<&Path, VediaError> {
    let path = Path::new(rel);
    if rel.is_empty() || path.is_absolute() {
        return Err(VediaError::new(
            "invalid_path",
            "素材路径必须是项目内的相对路径",
        ));
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(VediaError::new("invalid_path", "素材路径不能包含 .."));
    }
    Ok(path)
}

pub fn parse_project_json(text: &str) -> Result<Project, VediaError> {
    let value: serde_json::Value = serde_json::from_str(text)
        .map_err(|e| VediaError::new("invalid_project", format!("项目文件不是合法 JSON：{e}")))?;
    let version = value
        .get("schema_version")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| VediaError::new("invalid_project", "项目文件缺少 schema_version"))?;
    if version > u64::from(SCHEMA_VERSION) {
        return Err(VediaError::new(
            "schema_too_new",
            format!(
                "项目格式版本是 {version}，这个 Vedia 只认识 {SCHEMA_VERSION}。请用更新的版本打开，不要部分读取。"
            ),
        ));
    }
    if version < u64::from(SCHEMA_VERSION) {
        return Err(VediaError::new(
            "schema_too_old",
            format!("项目格式版本是 {version}，还没有迁移到 {SCHEMA_VERSION}。"),
        ));
    }
    let project: Project = serde_json::from_value(value)
        .map_err(|e| VediaError::new("invalid_project", format!("项目文件字段无法读取：{e}")))?;
    validate_project(&project)?;
    Ok(project)
}

pub fn validate_project(project: &Project) -> Result<(), VediaError> {
    if project.schema_version != SCHEMA_VERSION {
        return Err(VediaError::new("invalid_project", "schema_version 不正确"));
    }
    if project.timebase != TIMEBASE {
        return Err(VediaError::new(
            "invalid_project",
            "时间基必须是 1000000/1（微秒整数）",
        ));
    }
    if project.episodes.is_empty() {
        return Err(VediaError::new("invalid_project", "项目至少要有一集"));
    }
    let active = project
        .active_episode_id
        .as_deref()
        .ok_or_else(|| VediaError::new("invalid_project", "没有当前集"))?;
    if !project.episodes.iter().any(|e| e.id == active) {
        return Err(VediaError::new("invalid_project", "当前集不存在"));
    }
    if project.settings.width < 16
        || project.settings.height < 16
        || project.settings.width > 7680
        || project.settings.height > 7680
        || project.settings.width % 2 != 0
        || project.settings.height % 2 != 0
    {
        return Err(VediaError::new("invalid_project", "分辨率不合法"));
    }
    if timeutil::parse_ratio(&project.settings.fps).is_none() {
        return Err(VediaError::new("invalid_project", "帧率不合法"));
    }

    let mut ids = HashSet::new();
    let mut claim = |id: &str, what: &str| -> Result<(), VediaError> {
        if id.is_empty() || !ids.insert(id.to_string()) {
            return Err(VediaError::new(
                "invalid_project",
                format!("{what} 的 id 重复或为空"),
            ));
        }
        Ok(())
    };

    for asset in &project.assets {
        claim(&asset.id, "素材")?;
        safe_relative(&asset.relative_path)?;
        if let Some(version_out) = asset.probe.as_ref().and_then(|p| p.duration_us) {
            if version_out < 0 {
                return Err(VediaError::new("invalid_project", "素材时长为负"));
            }
        }
    }

    for episode in &project.episodes {
        claim(&episode.id, "集")?;
        let mut kinds = HashSet::new();
        for track in &episode.tracks {
            claim(&track.id, "轨道")?;
            if !kinds.insert(track.kind) {
                return Err(VediaError::new("invalid_project", "同一集里轨道类型重复"));
            }
            validate_track(project, track, &mut claim)?;
        }
        for kind in [
            TrackKind::Picture,
            TrackKind::Voice,
            TrackKind::Original,
            TrackKind::SoundEffect,
            TrackKind::Music,
        ] {
            if !kinds.contains(&kind) {
                return Err(VediaError::new("invalid_project", "集缺少轨道"));
            }
        }
        for cue in &episode.subtitles {
            claim(&cue.id, "字幕")?;
            if cue.end_us <= cue.start_us {
                return Err(VediaError::new(
                    "invalid_project",
                    "字幕结束时间必须晚于开始时间",
                ));
            }
        }
        for scene in &episode.scenes {
            claim(&scene.id, "场")?;
            for shot in &scene.shots {
                claim(&shot.id, "镜头")?;
                validate_shot(project, shot, &mut claim)?;
            }
        }
    }
    Ok(())
}

fn validate_shot(
    project: &Project,
    shot: &Shot,
    claim: &mut impl FnMut(&str, &str) -> Result<(), VediaError>,
) -> Result<(), VediaError> {
    for slot in [&shot.slots.picture, &shot.slots.voice, &shot.slots.original] {
        if let Some(id) = &slot.current_version_id {
            if !slot.versions.iter().any(|v| &v.id == id) {
                return Err(VediaError::new("invalid_project", "槽位当前版本不存在"));
            }
        }
        for version in &slot.versions {
            claim(&version.id, "素材版本")?;
            if project.asset(&version.asset_id).is_err() {
                return Err(VediaError::new("invalid_project", "版本指向了不存在的素材"));
            }
            if version.source_in_us < 0 {
                return Err(VediaError::new("invalid_project", "版本入点为负"));
            }
            if let Some(out) = version.source_out_us {
                if out <= version.source_in_us {
                    return Err(VediaError::new("invalid_project", "版本出点必须大于入点"));
                }
            }
        }
    }
    Ok(())
}

fn validate_track(
    project: &Project,
    track: &Track,
    claim: &mut impl FnMut(&str, &str) -> Result<(), VediaError>,
) -> Result<(), VediaError> {
    for clip in &track.clips {
        claim(&clip.id, "片段")?;
    }
    let mut clips: Vec<&Clip> = track.clips.iter().collect();
    clips.sort_by_key(|c| c.timeline_start_us);
    if track.kind == TrackKind::Picture {
        let mut cursor = 0i64;
        for clip in &clips {
            if (clip.timeline_start_us - cursor).abs() > 1_000 {
                return Err(VediaError::new(
                    "invalid_project",
                    "画面轨的片段必须从 0 开始并且首尾相接",
                ));
            }
            cursor += clip.timeline_duration_us;
        }
    } else {
        for pair in clips.windows(2) {
            let end = pair[0].timeline_start_us + pair[0].timeline_duration_us;
            if end > pair[1].timeline_start_us + 1_000 {
                return Err(VediaError::new(
                    "invalid_project",
                    "同一条音轨上的片段不能重叠",
                ));
            }
        }
    }
    for clip in &track.clips {
        validate_clip(project, clip)?;
    }
    Ok(())
}

fn validate_clip(project: &Project, clip: &Clip) -> Result<(), VediaError> {
    if clip.timeline_duration_us <= 0 || clip.source_out_us <= clip.source_in_us {
        return Err(VediaError::new("invalid_project", "片段时长必须大于 0"));
    }
    let span = clip.source_out_us - clip.source_in_us;
    if clip.timeline_duration_us + 1_000 < span {
        return Err(VediaError::new("invalid_project", "片段时间线比入出点还短"));
    }
    if !clip.hold_last_frame && (clip.timeline_duration_us - span).abs() > 1_000 {
        return Err(VediaError::new(
            "invalid_project",
            "没有定格时，片段时间线时长应等于入点到出点",
        ));
    }
    match (&clip.asset_id, clip.generated.as_deref()) {
        (None, Some("black")) => {}
        (Some(id), None) => {
            let asset = project.asset(id)?;
            if let Some(dur) = asset_duration_us(asset) {
                if clip.source_in_us < 0 || clip.source_out_us > dur + 2_000 {
                    return Err(VediaError::new("invalid_project", "片段出点超出素材时长"));
                }
            }
        }
        _ => {
            return Err(VediaError::new(
                "invalid_project",
                "片段必须引用素材，或者是黑场",
            ))
        }
    }
    Ok(())
}
