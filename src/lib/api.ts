import { uid } from "./time";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { clearLoudnessCache } from "./loudness";
import { clearWaveformCache } from "./waveform";
import type {
  Asset,
  FcpxmlExportResult,
  JianyingExportResult,
  Mp4ExportResult,
  Project,
  Scene,
  ToolchainStatus,
} from "../types/vedia";

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function toPlayableUrl(localPath: string | null | undefined): string | null {
  if (!localPath) return null;
  if (localPath.startsWith("blob:")) {
    return localPath;
  }
  if (/^https?:/i.test(localPath)) return null;
  if (isTauriEnv()) {
    return convertFileSrc(localPath);
  }
  return localPath;
}

export interface PreviewInspect {
  source_path: string;
  kind: string;
  video_codec: string | null;
  audio_codec: string | null;
  pix_fmt: string | null;
  width: number | null;
  height: number | null;
  likely_webview_playable: boolean;
  diagnostic: string;
}

export interface PreviewProxyResult {
  source_path: string;
  preview_path: string;
  reused: boolean;
  encoder_used: string;
  bytes: number;
}

export interface PreviewCacheStatus {
  directory: string;
  files: number;
  bytes: number;
  limit_bytes: number;
}

export async function inspectPreview(path: string): Promise<PreviewInspect | null> {
  if (!isTauriEnv() || path.startsWith("blob:")) return null;
  return invoke<PreviewInspect>("inspect_preview_cmd", { path });
}

export async function preparePreviewProxy(path: string): Promise<PreviewProxyResult> {
  return invoke<PreviewProxyResult>("prepare_preview_proxy_cmd", { path });
}

export async function previewCacheStatus(): Promise<PreviewCacheStatus | null> {
  if (!isTauriEnv()) return null;
  return invoke<PreviewCacheStatus>("preview_cache_status_cmd");
}

export async function clearPreviewCache(): Promise<PreviewCacheStatus | null> {
  if (!isTauriEnv()) return null;
  return invoke<PreviewCacheStatus>("clear_preview_cache_cmd");
}

export async function getToolchainStatus(): Promise<ToolchainStatus> {
  if (!isTauriEnv()) {
    return {
      ffmpeg_path: null,
      ffprobe_path: null,
      video_encoder: "浏览器预览",
      hardware_accelerated: false,
    };
  }
  return invoke<ToolchainStatus>("get_toolchain_status");
}

export async function createProjectRemote(
  name: string,
  aspect: string,
  fps: string,
): Promise<Project> {
  return invoke<Project>("create_project", { name, aspect, fps });
}

export async function openProjectDialog(): Promise<{ path: string; project: Project } | null> {
  const selected = await open({
    title: "打开 Vedia 工程",
    multiple: false,
    filters: [{ name: "Vedia 工程", extensions: ["vedia", "json"] }],
  });
  if (!selected || typeof selected !== "string") return null;
  const project = await invoke<Project>("open_project", { path: selected });
  return { path: selected, project };
}

export async function openProjectPath(path: string): Promise<{ path: string; project: Project }> {
  const project = await invoke<Project>("open_project", { path });
  return { path, project };
}

export async function saveProjectDialog(
  project: Project,
  existingPath: string | null,
): Promise<{ path: string; project: Project } | null> {
  const path =
    existingPath ??
    (await save({
      title: "保存 Vedia 工程",
      defaultPath: `${project.name}.vedia.json`,
      filters: [{ name: "Vedia 工程", extensions: ["json", "vedia"] }],
    }));
  if (!path) return null;
  const saved = await invoke<Project>("save_project", { path, project });
  return { path, project: saved };
}

export async function pickAndProbeMedia(
  mode: "video" | "audio",
  multiple = true,
): Promise<Asset[]> {
  const filters =
    mode === "video"
      ? [
          {
            name: "视频与图片",
            extensions: ["mp4", "mov", "mkv", "webm", "m4v", "png", "jpg", "jpeg", "webp"],
          },
        ]
      : [{ name: "音频文件", extensions: ["mp3", "wav", "m4a", "aac", "flac", "ogg"] }];

  const selected = await open({
    title: mode === "video" ? "选择 AI 抽卡视频/图片（零拷贝直读）" : "选择配音或 BGM 音频",
    multiple,
    filters,
  });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  if (paths.length === 0) return [];
  return probePaths(paths);
}

export function errorMessage(err: unknown): string {
  return err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
}

export async function probePaths(paths: string[]): Promise<Asset[]> {
  return invoke<Asset[]>("probe_local_files", { paths });
}

export async function parseStoryboardScript(text: string): Promise<Scene[]> {
  if (!isTauriEnv()) {
    return [];
  }
  return invoke<Scene[]>("parse_storyboard_script", { text });
}

export async function exportMp4Dialog(
  project: Project,
  report: (job: { id: string; percent: number }) => void,
): Promise<Mp4ExportResult | null> {
  const outputPath = await save({
    title: "导出 H.264 MP4 成片",
    defaultPath: `${project.name}.mp4`,
    filters: [{ name: "MP4 视频", extensions: ["mp4"] }],
  });
  if (!outputPath) return null;
  const jobId = uid();
  const progress = new Channel<number>();
  let active = true;
  progress.onmessage = (percent) => {
    if (active) report({ id: jobId, percent });
  };
  report({ id: jobId, percent: 0 });
  try {
    return await invoke<Mp4ExportResult>("export_mp4_cmd", {
      project,
      outputPath,
      jobId,
      progress,
    });
  } finally {
    active = false;
  }
}

export async function exportJianyingDialog(project: Project): Promise<JianyingExportResult | null> {
  const parentDir = await open({
    title: "选择剪映草稿输出目录（可直接选 JianyingPro Drafts 文件夹）",
    directory: true,
    multiple: false,
  });
  if (!parentDir || typeof parentDir !== "string") return null;
  return invoke<JianyingExportResult>("export_jianying_cmd", { project, parentDir });
}

export async function exportFcpxmlDialog(project: Project): Promise<FcpxmlExportResult | null> {
  const outputPath = await save({
    title: "导出 FCPXML（达芬奇 / Final Cut Pro / Premiere）",
    defaultPath: `${project.name}.fcpxml`,
    filters: [{ name: "FCPXML", extensions: ["fcpxml"] }],
  });
  if (!outputPath) return null;
  return invoke<FcpxmlExportResult>("export_fcpxml_cmd", { project, outputPath });
}

export async function importSrtDialog(project: Project): Promise<Project | null> {
  if (!isTauriEnv()) return null;
  const selected = await open({
    title: "导入标准 SRT 字幕",
    multiple: false,
    filters: [{ name: "SRT 字幕", extensions: ["srt"] }],
  });
  if (!selected || typeof selected !== "string") return null;
  return invoke<Project>("import_srt_cmd", { project, path: selected });
}

export async function clearMediaCache(): Promise<number> {
  clearWaveformCache();
  clearLoudnessCache();
  if (!isTauriEnv()) return 0;
  return invoke<number>("clear_media_cache_cmd");
}

export async function exportDocumentDialog(project: Project, kind: "csv" | "srt" | "retakes") {
  const episode = project.episodes.find((ep) => ep.id === project.active_episode_id);
  const name = `${project.name} - ${episode?.title ?? "本集"}`.replace(/[\\/:*?"<>|]/g, "_");
  const title = kind === "csv" ? "分镜清单" : kind === "retakes" ? "补镜清单" : "字幕";
  const ext = kind === "retakes" ? "csv" : kind;
  const outputPath = await save({
    title: "导出" + title,
    defaultPath: `${name} - ${title}.${ext}`,
    filters: [{ name: title, extensions: [ext] }],
  });
  if (!outputPath) return null;
  return invoke<string>("export_document_cmd", { project, outputPath, kind });
}
