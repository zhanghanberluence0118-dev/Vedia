export type AssetKind = "video" | "audio" | "image";
export type TakeRating = "starred" | "normal" | "rejected";

export type TransitionKind = "none" | "crossfade" | "fade_black";
export type SubtitlePreset = "classic" | "short_drama" | "minimal" | "top_caption" | "custom";
export type SubtitlePosition = "bottom" | "lower_third" | "center" | "top";
export type SafeFrameMode = "auto" | "9:16" | "16:9";

export interface ShotTransition {
  kind: TransitionKind;
  duration_us: number;
}

export interface SubtitleStyle {
  preset: SubtitlePreset | string;
  font_size: number;
  position: SubtitlePosition | string;
  outline: boolean;
  outline_width: number;
  background: boolean;
  background_opacity: number;
  color: string;
}

export interface ProjectSettings {
  width: number;
  height: number;
  aspect: string;
  fps: string;
  audio_sample_rate: number;
  audio_fade_ms?: number;
  subtitle_style?: SubtitleStyle;
  burn_subtitles?: boolean;
  safe_frame_enabled?: boolean;
  safe_frame_mode?: SafeFrameMode | string;
}

export interface Asset {
  id: string;
  source_path: string;
  file_name: string;
  kind: AssetKind;
  duration_us: number;
  width: number | null;
  height: number | null;
  has_audio: boolean;
  thumbnail_path: string | null;
  peaks_path?: string | null;
}

export interface TrackMix {
  muted: boolean;
  solo: boolean;
}

export interface AudioMix {
  voice_loudness_enabled: boolean;
  voice_loudness_target_lufs: number;
  bgm_ducking_enabled: boolean;
  bgm_ducking_db: number;
  picture: TrackMix;
  voice: TrackMix;
  bgm: TrackMix;
}

export interface Take {
  id: string;
  asset_id: string;
  label: string;
  trim_in_us: number;
  trim_out_us: number;
  volume: number;
  rating: TakeRating;
  note: string;
  created_at: string;
}

export interface ReviewMark {
  id: string;
  category: string;
  text: string;
  offset_us: number;
  picture_id: string | null;
  voice_id: string | null;
  picture_in_us: number;
  voice_in_us: number;
  redo: boolean;
  resolved: boolean;
}

export interface Shot {
  review_marks?: ReviewMark[];
  id: string;
  number: number;
  title: string;
  picture_description: string;
  dialogue_text: string;
  picture_takes: Take[];
  active_picture_id: string | null;
  voice_takes: Take[];
  active_voice_id: string | null;
  subtitle_enabled: boolean;
  fallback_duration_us: number;
  transition_out?: ShotTransition;
}

export interface Scene {
  id: string;
  number: number;
  title: string;
  shots: Shot[];
}

export interface BgmClip {
  id: string;
  asset_id: string;
  label: string;
  timeline_start_us: number;
  trim_in_us: number;
  trim_out_us: number;
  volume: number;
  muted: boolean;
}

export interface CutContent {
  scenes: Scene[];
  bgm_clips: BgmClip[];
  audio_mix?: AudioMix;
}

export interface EpisodeCut extends CutContent {
  id: string;
  name: string;
  created_at: string;
}

export interface Episode extends CutContent {
  id: string;
  number: number;
  title: string;
  cuts?: EpisodeCut[];
}

export interface Project {
  schema_version: number;
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  settings: ProjectSettings;
  assets: Asset[];
  episodes: Episode[];
  active_episode_id: string;
}

export interface AssembledShot {
  review_marks: ReviewMark[];
  shot_id: string;
  scene_id: string;
  scene_number: number;
  shot_number: number;
  title: string;
  dialogue_text: string;
  subtitle_enabled: boolean;
  timeline_start_us: number;
  duration_us: number;
  picture_take: Take | null;
  picture_asset: Asset | null;
  voice_take: Take | null;
  voice_asset: Asset | null;
  transition_out: ShotTransition;
}

export interface ToolchainStatus {
  ffmpeg_path: string | null;
  ffprobe_path: string | null;
  video_encoder: string;
  hardware_accelerated: boolean;
}

export interface Mp4ExportResult {
  output_path: string;
  srt_path: string | null;
  encoder_used: string;
  duration_us: number;
}

export interface JianyingExportResult {
  draft_dir: string;
  video_segments: number;
  audio_segments: number;
  subtitle_segments: number;
  total_duration_us: number;
}

export interface FcpxmlExportResult {
  output_path: string;
  clip_count: number;
  total_duration_us: number;
}
