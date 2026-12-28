export type AssetKind = "video" | "audio" | "image";
export type TakeRating = "starred" | "normal" | "rejected";

export interface ProjectSettings {
  width: number;
  height: number;
  aspect: string;
  fps: string;
  audio_sample_rate: number;
  export_preset?: string | null;
}

export type MarkerStatus = "pending" | "resolved";

export interface Marker {
  id: string;
  time_us: number;
  text: string;
  status: MarkerStatus;
  created_at: string;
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
  markers?: Marker[];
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

export interface ExportPreset {
  id: string;
  label: string;
  platforms: string;
  aspect: string;
  width: number;
  height: number;
  fps: string;
  video_bitrate_kbps: number;
  audio_bitrate_kbps: number;
}

export interface ExportEstimate {
  preset_id: string;
  duration_us: number;
  video_bitrate_kbps: number;
  audio_bitrate_kbps: number;
  estimated_bytes: number;
  width: number;
  height: number;
  fps: string;
}

export interface MissingMedia {
  asset_id: string;
  file_name: string;
  source_path: string;
  reason: string;
}

export interface SnapshotInfo {
  id: string;
  path: string;
  created_at: string;
  project_id: string;
  project_name: string;
  bytes: number;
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
