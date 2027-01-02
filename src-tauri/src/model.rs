use crate::timeutil::{new_id, now_iso};
use serde::{Deserialize, Serialize};

pub const SCHEMA_VERSION: u32 = 2;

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loudness_lufs: Option<i32>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub music_ducking: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ducking_depth: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle_style: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub burn_subtitles: bool,
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            width: 1080,
            height: 1920,
            aspect: "9:16".to_string(),
            fps: "25/1".to_string(),
            audio_sample_rate: 48000,
            loudness_lufs: None,
            music_ducking: false,
            ducking_depth: None,
            subtitle_style: None,
            burn_subtitles: false,
        }
    }
}

impl ProjectSettings {
    pub fn loudness_target(&self) -> Option<i32> {
        match self.loudness_lufs {
            Some(-14) | Some(-16) => self.loudness_lufs,
            _ => None,
        }
    }

    pub fn ducking_depth(&self) -> f32 {
        self.ducking_depth
            .filter(|depth| depth.is_finite())
            .unwrap_or(0.4)
            .clamp(0.2, 0.7)
    }

    pub fn caption_style(&self) -> &str {
        match self.subtitle_style.as_deref() {
            Some("vertical_stroke" | "cinema_bottom" | "high_contrast" | "default") => {
                self.subtitle_style.as_deref().unwrap_or("default")
            }
            _ => "default",
        }
    }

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
    pub muted: bool,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_out: Option<ShotTransition>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShotTransition {
    pub kind: String,
    pub duration_us: i64,
}

impl ShotTransition {
    pub fn resolved(&self) -> Option<(&str, i64)> {
        if self.kind != "dissolve" && self.kind != "fade_black" {
            return None;
        }
        Some((self.kind.as_str(), self.duration_us.clamp(200_000, 500_000)))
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
    #[serde(default)]
    pub fade_in_us: i64,
    #[serde(default)]
    pub fade_out_us: i64,
}

impl BgmClip {
    pub fn duration_us(&self, end_us: i64) -> i64 {
        self.trim_out_us
            .saturating_sub(self.trim_in_us)
            .min(end_us.saturating_sub(self.timeline_start_us))
            .max(0)
    }

    // Shortening the cut can shorten a music cue without editing the clip.
    // Compress both ramps proportionally, keeping the requested values intact.
    pub fn fades(&self, duration_us: i64) -> (i64, i64) {
        let a = self.fade_in_us.max(0);
        let b = self.fade_out_us.max(0);
        let duration = duration_us.max(0);
        let sum = i128::from(a) + i128::from(b);
        if sum <= i128::from(duration) {
            return (a, b);
        }
        let head = ((i128::from(a) * i128::from(duration) + sum / 2) / sum) as i64;
        (head, duration - head)
    }
}

fn default_bgm_volume() -> f32 {
    0.25
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpisodeCut {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub scenes: Vec<Scene>,
    pub bgm_clips: Vec<BgmClip>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_out: Option<ShotTransition>,
    pub timeline_start_us: i64,
    pub duration_us: i64,
    pub picture_take: Option<Take>,
    pub picture_asset: Option<Asset>,
    pub voice_take: Option<Take>,
    pub voice_asset: Option<Asset>,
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
        self.assemble_episode_range(None).0
    }

    /// Return whole intersecting shots at their absolute positions plus the
    /// full episode duration. An excerpt must keep the same frame, sample and
    /// fade origins without cloning all the takes and paths outside it.
    pub(crate) fn assemble_episode_range(
        &self,
        range: Option<std::ops::Range<i64>>,
    ) -> (Vec<AssembledShot>, i64) {
        let Some(ep) = self.active_episode() else {
            return (Vec::new(), 0);
        };
        // Build one borrowed index per assembly. It disappears with the
        // snapshot, so a relink never observes stale asset data. Keep the
        // first matching row, just like Project::asset on older edits.
        let mut media = std::collections::HashMap::with_capacity(self.assets.len());
        for asset in &self.assets {
            media.entry(asset.id.as_str()).or_insert(asset);
        }
        let lookup = |take: &Take| media.get(take.asset_id.as_str()).copied().cloned();
        let mut out = Vec::new();
        let mut cursor = 0i64;
        for scene in &ep.scenes {
            for shot in &scene.shots {
                let picture = shot
                    .active_picture_id
                    .as_deref()
                    .and_then(|id| shot.picture_takes.iter().find(|t| t.id == id));
                let voice = shot
                    .active_voice_id
                    .as_deref()
                    .and_then(|id| shot.voice_takes.iter().find(|t| t.id == id));
                let duration_us = picture
                    .or(voice)
                    .map(|t| t.trim_out_us.saturating_sub(t.trim_in_us).max(100_000))
                    .unwrap_or_else(|| shot.fallback_duration_us.max(500_000));
                let start = cursor;
                cursor = cursor.saturating_add(duration_us);
                if range
                    .as_ref()
                    .is_some_and(|r| r.is_empty() || start >= r.end || cursor <= r.start)
                {
                    continue;
                }
                out.push(AssembledShot {
                    shot_id: shot.id.clone(),
                    scene_number: scene.number,
                    shot_number: shot.number,
                    title: shot.title.clone(),
                    dialogue_text: shot.dialogue_text.clone(),
                    subtitle_enabled: shot.subtitle_enabled,
                    transition_out: shot.transition_out.clone(),
                    timeline_start_us: start,
                    duration_us,
                    picture_take: picture.cloned(),
                    picture_asset: picture.and_then(lookup),
                    voice_take: voice.cloned(),
                    voice_asset: voice.and_then(lookup),
                });
            }
        }
        (out, cursor)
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
            transition_out: None,
        }
    }
}
