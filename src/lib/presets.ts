import { assembleEpisode } from "../store/useWorkbenchStore";
import type { ExportEstimate, ExportPreset, MissingMedia, Project } from "../types/vedia";

export const EXPORT_PRESETS: ExportPreset[] = [
  {
    id: "vertical_1080",
    label: "抖音 / 小红书 / 快手",
    platforms: "竖屏短剧交付",
    aspect: "9:16",
    width: 1080,
    height: 1920,
    fps: "30/1",
    video_bitrate_kbps: 8000,
    audio_bitrate_kbps: 192,
  },
  {
    id: "landscape_1080",
    label: "B站 / YouTube",
    platforms: "横屏 1080p",
    aspect: "16:9",
    width: 1920,
    height: 1080,
    fps: "30/1",
    video_bitrate_kbps: 8000,
    audio_bitrate_kbps: 192,
  },
  {
    id: "review_720",
    label: "轻量审片",
    platforms: "720p 审片样片",
    aspect: "source",
    width: 1280,
    height: 720,
    fps: "30/1",
    video_bitrate_kbps: 2500,
    audio_bitrate_kbps: 128,
  },
];

export function resolvePreset(project: Project, presetId?: string | null): ExportPreset {
  const id = presetId || project.settings.export_preset || "vertical_1080";
  const found = EXPORT_PRESETS.find((p) => p.id === id) ?? EXPORT_PRESETS[0];
  if (found.id !== "review_720") return found;
  const aspect = project.settings.aspect;
  if (aspect === "16:9") return { ...found, width: 1280, height: 720, aspect, fps: project.settings.fps };
  if (aspect === "1:1") return { ...found, width: 720, height: 720, aspect, fps: project.settings.fps };
  return { ...found, width: 720, height: 1280, aspect: "9:16", fps: project.settings.fps };
}

export function estimateExport(project: Project, presetId?: string | null): ExportEstimate {
  const preset = resolvePreset(project, presetId);
  const duration_us = assembleEpisode(project).reduce((n, s) => n + s.duration_us, 0);
  const bits = (preset.video_bitrate_kbps + preset.audio_bitrate_kbps) * 1000;
  return {
    preset_id: preset.id,
    duration_us,
    video_bitrate_kbps: preset.video_bitrate_kbps,
    audio_bitrate_kbps: preset.audio_bitrate_kbps,
    estimated_bytes: Math.round((bits * duration_us) / 8 / 1_000_000),
    width: preset.width,
    height: preset.height,
    fps: preset.fps,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatBitrate(estimate: ExportEstimate): string {
  return `${(estimate.video_bitrate_kbps / 1000).toFixed(1)} Mbps 视频 + ${estimate.audio_bitrate_kbps} kbps 音频`;
}

export function browserMissingMedia(project: Project): MissingMedia[] {
  const used = new Set<string>();
  const missing: MissingMedia[] = [];
  const consider = (id: string | undefined, reason: string) => {
    if (!id || used.has(id)) return;
    used.add(id);
    const asset = project.assets.find((a) => a.id === id);
    if (!asset) {
      missing.push({ asset_id: id, file_name: "", source_path: "", reason: `${reason}引用无效` });
      return;
    }
    const path = asset.source_path;
    if (path.startsWith("blob:") || /^https?:/i.test(path)) return;
    missing.push({
      asset_id: asset.id,
      file_name: asset.file_name,
      source_path: asset.source_path,
      reason: `${reason}文件缺失`,
    });
  };
  for (const shot of assembleEpisode(project)) {
    consider(shot.picture_take?.asset_id, "画面");
    consider(shot.voice_take?.asset_id, "配音");
  }
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  for (const bgm of ep?.bgm_clips ?? []) {
    if (!bgm.muted) consider(bgm.asset_id, "配乐");
  }
  return missing;
}

export interface ProgressTick {
  frame?: number;
  timeUs?: number;
  done?: boolean;
}

export function parseFfmpegProgressLine(line: string): ProgressTick | null {
  const trimmed = line.trim();
  const eq = trimmed.indexOf("=");
  if (eq < 0) return null;
  const key = trimmed.slice(0, eq);
  const value = trimmed.slice(eq + 1);
  if (value === "N/A") return null;
  if (key === "frame") {
    const frame = Number(value);
    return Number.isFinite(frame) ? { frame } : null;
  }
  if (key === "out_time_us" || key === "out_time_ms") {
    const timeUs = Number(value);
    return Number.isFinite(timeUs) ? { timeUs } : null;
  }
  if (key === "out_time") {
    const parts = value.split(":");
    if (parts.length !== 3) return null;
    const timeUs = Math.round(
      (Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])) * 1_000_000,
    );
    return Number.isFinite(timeUs) ? { timeUs } : null;
  }
  if (key === "progress") return { done: value === "end" };
  return null;
}

export function progressPercent(tick: ProgressTick, durationUs: number, totalFrames?: number): number | null {
  if (tick.done) return 99;
  if (tick.timeUs != null) return Math.max(0, Math.min(99, Math.floor((tick.timeUs * 100) / Math.max(1, durationUs))));
  if (tick.frame != null && totalFrames) {
    return Math.max(0, Math.min(99, Math.floor((tick.frame * 100) / totalFrames)));
  }
  return null;
}
