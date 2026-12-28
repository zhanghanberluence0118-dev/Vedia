use crate::timeutil::{new_id, now_iso};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const SCHEMA_VERSION: u32 = 2;
pub const DEFAULT_TRANSITION_US: i64 = 500_000;
pub const MIN_TRANSITION_US: i64 = 100_000;
pub const MIN_SHOT_REMAIN_US: i64 = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub settings: ProjectSettings,
    pub assets: Vec<Asset>,
    pub episodes: Vec<Episode>,
    pub active_episode_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectSettings {
    pub width: u32,
    pub height: u32,
    pub aspect: String,
    pub fps: String,
    pub audio_sample_rate: u32,
    #[serde(default = "default_audio_fade_ms")]
    pub audio_fade_ms: u32,
    #[serde(default)]
    pub subtitle_style: SubtitleStyle,
    #[serde(default)]
    pub burn_subtitles: bool,
    #[serde(default)]
    pub safe_frame_enabled: bool,
    #[serde(default = "default_safe_frame_mode")]
    pub safe_frame_mode: String,
}

fn default_audio_fade_ms() -> u32 {
    20
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            width: 1080,
            height: 1920,
            aspect: "9:16".to_string(),
            fps: "25/1".to_string(),
            audio_sample_rate: 48000,
            audio_fade_ms: default_audio_fade_ms(),
            subtitle_style: SubtitleStyle::default(),
            burn_subtitles: false,
            safe_frame_enabled: false,
            safe_frame_mode: default_safe_frame_mode(),
        }
    }
}

fn default_safe_frame_mode() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SubtitleStyle {
    #[serde(default = "default_subtitle_preset")]
    pub preset: String,
    #[serde(default = "default_font_size")]
    pub font_size: u32,
    #[serde(default = "default_subtitle_position")]
    pub position: String,
    #[serde(default = "default_true")]
    pub outline: bool,
    #[serde(default = "default_outline_width")]
    pub outline_width: u32,
    #[serde(default = "default_true")]
    pub background: bool,
    #[serde(default = "default_background_opacity")]
    pub background_opacity: f32,
    #[serde(default = "default_subtitle_color")]
    pub color: String,
}

fn default_subtitle_preset() -> String {
    "classic".to_string()
}
fn default_font_size() -> u32 {
    42
}
fn default_subtitle_position() -> String {
    "bottom".to_string()
}
fn default_outline_width() -> u32 {
    2
}
fn default_background_opacity() -> f32 {
    0.7
}
fn default_subtitle_color() -> String {
    "#FFFFFF".to_string()
}

impl Default for SubtitleStyle {
    fn default() -> Self {
        Self::preset("classic")
    }
}

impl SubtitleStyle {
    pub fn preset(name: &str) -> Self {
        match name {
            "short_drama" => Self {
                preset: "short_drama".into(),
                font_size: 48,
                position: "lower_third".into(),
                outline: true,
                outline_width: 3,
                background: false,
                background_opacity: 0.0,
                color: "#FFFFFF".into(),
            },
            "minimal" => Self {
                preset: "minimal".into(),
                font_size: 36,
                position: "bottom".into(),
                outline: true,
                outline_width: 1,
                background: false,
                background_opacity: 0.0,
                color: "#F8FAFC".into(),
            },
            "top_caption" => Self {
                preset: "top_caption".into(),
                font_size: 40,
                position: "top".into(),
                outline: true,
                outline_width: 2,
                background: true,
                background_opacity: 0.55,
                color: "#FFFFFF".into(),
            },
            _ => Self {
                preset: "classic".into(),
                font_size: 42,
                position: "bottom".into(),
                outline: true,
                outline_width: 2,
                background: true,
                background_opacity: 0.7,
                color: "#FFFFFF".into(),
            },
        }
    }

    pub fn normalize(&mut self) {
        if !matches!(
            self.preset.as_str(),
            "classic" | "short_drama" | "minimal" | "top_caption" | "custom"
        ) {
            *self = Self::preset("classic");
            return;
        }
        self.font_size = self.font_size.clamp(18, 96);
        if !matches!(
            self.position.as_str(),
            "bottom" | "lower_third" | "center" | "top"
        ) {
            self.position = "bottom".into();
        }
        self.outline_width = self.outline_width.clamp(0, 8);
        self.background_opacity = self.background_opacity.clamp(0.0, 1.0);
        if !self.color.starts_with('#') || self.color.len() != 7 {
            self.color = "#FFFFFF".into();
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    Video,
    Audio,
    Image,
}

/// Zero-copy local asset reference. Never duplicates large media files.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Asset {
    pub id: String,
    pub source_path: String,
    pub file_name: String,
    pub kind: AssetKind,
    pub duration_us: i64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub has_audio: bool,
    pub thumbnail_path: Option<String>,
    /// Compact peak envelope for timeline waveforms. Local cache only; never written to `.vedia.json`.
    #[serde(default, skip_serializing)]
    pub peaks_path: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TakeRating {
    Starred,
    Normal,
    Rejected,
}

impl Default for TakeRating {
    fn default() -> Self {
        Self::Normal
    }
}

/// A single AI generation take (v1, v2, v3...) attached to a shot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Take {
    pub id: String,
    pub asset_id: String,
    pub label: String,
    pub trim_in_us: i64,
    pub trim_out_us: i64,
    #[serde(default = "default_volume")]
    pub volume: f32,
    #[serde(default)]
    pub rating: TakeRating,
    #[serde(default)]
    pub note: String,
    pub created_at: String,
}

fn default_volume() -> f32 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewMark {
    pub id: String,
    pub category: String,
    pub text: String,
    pub offset_us: i64,
    pub picture_id: Option<String>,
    pub voice_id: Option<String>,
    pub picture_in_us: i64,
    pub voice_in_us: i64,
    pub redo: bool,
    pub resolved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Shot {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub review_marks: Vec<ReviewMark>,
    pub id: String,
    pub number: u32,
    pub title: String,
    pub picture_description: String,
    pub dialogue_text: String,
    pub picture_takes: Vec<Take>,
    pub active_picture_id: Option<String>,
    pub voice_takes: Vec<Take>,
    pub active_voice_id: Option<String>,
    #[serde(default = "default_true")]
    pub subtitle_enabled: bool,
    #[serde(default = "default_shot_duration")]
    pub fallback_duration_us: i64,
    #[serde(default, skip_serializing_if = "ShotTransition::is_cut")]
    pub transition_out: ShotTransition,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKind {
    #[default]
    None,
    Crossfade,
    FadeBlack,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShotTransition {
    #[serde(default)]
    pub kind: TransitionKind,
    #[serde(default = "default_transition_us")]
    pub duration_us: i64,
}

fn default_transition_us() -> i64 {
    DEFAULT_TRANSITION_US
}

impl Default for ShotTransition {
    fn default() -> Self {
        Self {
            kind: TransitionKind::None,
            duration_us: DEFAULT_TRANSITION_US,
        }
    }
}

impl ShotTransition {
    pub fn is_cut(&self) -> bool {
        self.kind == TransitionKind::None || self.duration_us <= 0
    }

    pub fn overlap_us(&self) -> i64 {
        if self.kind == TransitionKind::Crossfade && self.duration_us > 0 {
            self.duration_us
        } else {
            0
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_shot_duration() -> i64 {
    3_000_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scene {
    pub id: String,
    pub number: u32,
    pub title: String,
    pub shots: Vec<Shot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BgmClip {
    pub id: String,
    pub asset_id: String,
    pub label: String,
    pub timeline_start_us: i64,
    pub trim_in_us: i64,
    pub trim_out_us: i64,
    #[serde(default = "default_bgm_volume")]
    pub volume: f32,
    #[serde(default)]
    pub muted: bool,
}

fn default_bgm_volume() -> f32 {
    0.25
}

/// Per-track mute / solo. Mute wins when both are set.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TrackMix {
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
}

/// Episode mix controls. Missing fields keep older v2 projects unchanged.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AudioMix {
    #[serde(default)]
    pub voice_loudness_enabled: bool,
    #[serde(default = "default_loudness_lufs")]
    pub voice_loudness_target_lufs: f32,
    #[serde(default)]
    pub bgm_ducking_enabled: bool,
    #[serde(default = "default_ducking_db")]
    pub bgm_ducking_db: f32,
    #[serde(default)]
    pub picture: TrackMix,
    #[serde(default)]
    pub voice: TrackMix,
    #[serde(default)]
    pub bgm: TrackMix,
}

fn default_loudness_lufs() -> f32 {
    -16.0
}

fn default_ducking_db() -> f32 {
    -12.0
}

impl Default for AudioMix {
    fn default() -> Self {
        Self {
            voice_loudness_enabled: false,
            voice_loudness_target_lufs: default_loudness_lufs(),
            bgm_ducking_enabled: false,
            bgm_ducking_db: default_ducking_db(),
            picture: TrackMix::default(),
            voice: TrackMix::default(),
            bgm: TrackMix::default(),
        }
    }
}

impl AudioMix {
    pub fn normalize(&mut self) {
        if !self.voice_loudness_target_lufs.is_finite() {
            self.voice_loudness_target_lufs = default_loudness_lufs();
        }
        self.voice_loudness_target_lufs = self.voice_loudness_target_lufs.clamp(-24.0, -9.0);
        if !self.bgm_ducking_db.is_finite() {
            self.bgm_ducking_db = default_ducking_db();
        }
        self.bgm_ducking_db = self.bgm_ducking_db.clamp(-36.0, 0.0);
    }

    pub fn any_solo(&self) -> bool {
        self.picture.solo || self.voice.solo || self.bgm.solo
    }

    pub fn track_audible(&self, track: &TrackMix) -> bool {
        if track.muted {
            return false;
        }
        if self.any_solo() {
            track.solo
        } else {
            true
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpisodeCut {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub scenes: Vec<Scene>,
    pub bgm_clips: Vec<BgmClip>,
    #[serde(default)]
    pub audio_mix: AudioMix,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Episode {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cuts: Vec<EpisodeCut>,
    pub id: String,
    pub number: u32,
    pub title: String,
    pub scenes: Vec<Scene>,
    #[serde(default)]
    pub bgm_clips: Vec<BgmClip>,
    #[serde(default)]
    pub audio_mix: AudioMix,
}

/// Flattened, derived timeline item for playback and exporters (MP4 / Jianying / FCPXML).
#[derive(Debug, Clone, Serialize)]
pub struct AssembledShot {
    pub shot_id: String,
    pub scene_number: u32,
    pub shot_number: u32,
    pub title: String,
    pub dialogue_text: String,
    pub subtitle_enabled: bool,
    pub timeline_start_us: i64,
    pub duration_us: i64,
    pub picture_take: Option<Take>,
    pub picture_asset: Option<Asset>,
    pub voice_take: Option<Take>,
    pub voice_asset: Option<Asset>,
    pub transition_out: ShotTransition,
}

impl Project {
    pub fn new(name: impl Into<String>, aspect: &str, fps: &str) -> Self {
        let now = now_iso();
        let ep = Episode::new(1, "第 1 集");
        let active_episode_id = ep.id.clone();
        let mut settings = ProjectSettings::default();
        settings.apply_aspect(aspect);
        settings.fps = fps.to_string();
        Self {
            schema_version: SCHEMA_VERSION,
            id: new_id(),
            name: name.into(),
            created_at: now.clone(),
            updated_at: now,
            settings,
            assets: Vec::new(),
            episodes: vec![ep],
            active_episode_id,
        }
    }

    pub fn active_episode(&self) -> Option<&Episode> {
        self.episodes
            .iter()
            .find(|e| e.id == self.active_episode_id)
            .or_else(|| self.episodes.first())
    }

    pub fn asset(&self, id: &str) -> Option<&Asset> {
        self.assets.iter().find(|a| a.id == id)
    }

    pub fn assemble_active_episode(&self) -> Vec<AssembledShot> {
        let Some(ep) = self.active_episode() else {
            return Vec::new();
        };
        let assets: HashMap<&str, &Asset> = self.assets.iter().map(|a| (a.id.as_str(), a)).collect();
        let mut out = Vec::new();
        for scene in &ep.scenes {
            for shot in &scene.shots {
                let pic_take = shot
                    .active_picture_id
                    .as_deref()
                    .and_then(|id| shot.picture_takes.iter().find(|t| t.id == id))
                    .cloned();
                let pic_asset = pic_take
                    .as_ref()
                    .and_then(|t| assets.get(t.asset_id.as_str()).copied())
                    .cloned();

                let voice_take = shot
                    .active_voice_id
                    .as_deref()
                    .and_then(|id| shot.voice_takes.iter().find(|t| t.id == id))
                    .cloned();
                let voice_asset = voice_take
                    .as_ref()
                    .and_then(|t| assets.get(t.asset_id.as_str()).copied())
                    .cloned();

                let pic_dur = pic_take
                    .as_ref()
                    .map(|t| (t.trim_out_us - t.trim_in_us).max(100_000));
                let voice_dur = voice_take
                    .as_ref()
                    .map(|t| (t.trim_out_us - t.trim_in_us).max(100_000));

                // Picture duration drives the shot if present; otherwise voice or fallback.
                let duration_us = match (pic_dur, voice_dur) {
                    (Some(p), _) => p,
                    (None, Some(v)) => v,
                    (None, None) => shot.fallback_duration_us.max(500_000),
                };

                out.push(AssembledShot {
                    shot_id: shot.id.clone(),
                    scene_number: scene.number,
                    shot_number: shot.number,
                    title: shot.title.clone(),
                    dialogue_text: shot.dialogue_text.clone(),
                    subtitle_enabled: shot.subtitle_enabled,
                    timeline_start_us: 0,
                    duration_us,
                    picture_take: pic_take,
                    picture_asset: pic_asset,
                    voice_take,
                    voice_asset,
                    transition_out: shot.transition_out.clone(),
                });
            }
        }
        crate::transitions::place_on_timeline(&mut out);
        out
    }

    pub fn assemble_hard_cuts(&self) -> Vec<AssembledShot> {
        let mut shots = self.assemble_active_episode();
        let mut cursor = 0i64;
        for shot in &mut shots {
            shot.timeline_start_us = cursor;
            cursor += shot.duration_us;
            shot.transition_out = ShotTransition::default();
        }
        shots
    }

    pub fn output_duration_us(&self) -> i64 {
        crate::transitions::timeline_duration(&self.assemble_active_episode())
    }

    pub fn normalize(&mut self) {
        self.settings.subtitle_style.normalize();
        if !matches!(
            self.settings.safe_frame_mode.as_str(),
            "auto" | "9:16" | "16:9"
        ) {
            self.settings.safe_frame_mode = default_safe_frame_mode();
        }
        self.settings.audio_fade_ms = self.settings.audio_fade_ms.min(80);
        for episode in &mut self.episodes {
            episode.audio_mix.normalize();
            crate::transitions::clamp_scene_transitions(&mut episode.scenes);
            for cut in &mut episode.cuts {
                cut.audio_mix.normalize();
                crate::transitions::clamp_scene_transitions(&mut cut.scenes);
            }
        }
    }
}

impl ProjectSettings {
    pub fn apply_aspect(&mut self, aspect: &str) {
        match aspect {
            "16:9" => {
                self.width = 1920;
                self.height = 1080;
                self.aspect = "16:9".to_string();
            }
            "1:1" => {
                self.width = 1080;
                self.height = 1080;
                self.aspect = "1:1".to_string();
            }
            _ => {
                self.width = 1080;
                self.height = 1920;
                self.aspect = "9:16".to_string();
            }
        }
    }
}

impl Episode {
    pub fn new(number: u32, title: impl Into<String>) -> Self {
        Self {
            id: new_id(),
            number,
            title: title.into(),
            scenes: vec![Scene::new(1, "第 1 场")],
            bgm_clips: Vec::new(),
            cuts: Vec::new(),
            audio_mix: AudioMix::default(),
        }
    }
}

impl Scene {
    pub fn new(number: u32, title: impl Into<String>) -> Self {
        Self {
            id: new_id(),
            number,
            title: title.into(),
            shots: vec![Shot::new(1, "镜头 1")],
        }
    }
}

impl Shot {
    pub fn new(number: u32, title: impl Into<String>) -> Self {
        Self {
            id: new_id(),
            number,
            title: title.into(),
            picture_description: String::new(),
            dialogue_text: String::new(),
            picture_takes: Vec::new(),
            active_picture_id: None,
            voice_takes: Vec::new(),
            active_voice_id: None,
            subtitle_enabled: true,
            fallback_duration_us: 3_000_000,
            review_marks: Vec::new(),
            transition_out: ShotTransition::default(),
        }
    }
}
