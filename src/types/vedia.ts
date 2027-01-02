export type AssetKind = "video" | "audio" | "image";
export type TakeRating = "starred" | "normal" | "rejected";
export type SubtitlePosition = "bottom" | "top";
export type ExportCaptions = "enabled" | "all" | "none";

export interface ProjectSettings {
  width: number;
  height: number;
  aspect: string;
  fps: string;
  audio_sample_rate: number;
}

/** Optional production preferences. Missing fields keep the current defaults. */
export interface ProductionPrefs {
  subtitle_position?: SubtitlePosition;
  subtitle_max_chars?: number;
  subtitle_max_lines?: number;
  subtitle_default?: boolean;
  export_captions?: ExportCaptions;
}

/** Source metadata for a take or imported asset. Absent means local import. */
export interface MediaOrigin {
  provider: string;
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
  origin?: MediaOrigin;
}

export interface Take {
  id: string;
  asset_id: string;
  label: string;
  trim_in_us: number;
  trim_out_us: number;
  volume: number;
  muted?: boolean;
  rating: TakeRating;
  note: string;
  created_at: string;
  origin?: MediaOrigin;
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
  fade_in_us?: number;
  fade_out_us?: number;
}

export interface CutContent {
  scenes: Scene[];
  bgm_clips: BgmClip[];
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
  production?: ProductionPrefs;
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
