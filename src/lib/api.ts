import { pickBrowserMedia, probeBrowserFiles } from "./browserMedia";
import { sanitizeProjectForSave } from "./relink";
import { uid } from "./time";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  Asset,
  FcpxmlExportResult,
  JianyingExportResult,
  Mp4ExportResult,
  Project,
  Scene,
  ToolchainStatus,
} from "../types/vedia";

export interface MediaCacheStats {
  files: number;
  bytes: number;
}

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
  const saved = await invoke<Project>("save_project", {
    path,
    project: sanitizeProjectForSave(project),
  });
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

  if (!isTauriEnv()) {
    const files = await pickBrowserMedia({ mode });
    return probeBrowserFiles(multiple ? files : files.slice(0, 1));
  }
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

const MIXED_FILTERS = [
  {
    name: "短剧素材",
    extensions: [
      "mp4",
      "mov",
      "mkv",
      "webm",
      "m4v",
      "avi",
      "png",
      "jpg",
      "jpeg",
      "webp",
      "mp3",
      "wav",
      "m4a",
      "aac",
      "flac",
      "ogg",
    ],
  },
];

export async function pickAndProbeMixed(directory = false): Promise<Asset[]> {
  if (!isTauriEnv()) {
    const files = await pickBrowserMedia({ directory, mode: "mixed" });
    return probeBrowserFiles(files);
  }
  if (directory) {
    const selected = await open({
      title: "选择素材文件夹",
      directory: true,
      multiple: false,
    });
    if (!selected || typeof selected !== "string") return [];
    const paths = await invoke<string[]>("list_media_in_dir", { dir: selected });
    if (!paths.length) return [];
    return probePaths(paths);
  }
  const selected = await open({
    title: "批量导入画面、配音或配乐",
    multiple: true,
    filters: MIXED_FILTERS,
  });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  if (!paths.length) return [];
  return probePaths(paths);
}

export async function checkMissingAssets(project: Project): Promise<string[]> {
  if (!isTauriEnv()) {
    return project.assets
      .filter((asset) => !asset.source_path || asset.source_path.startsWith("missing:"))
      .map((asset) => asset.id);
  }
  return invoke<string[]>("missing_assets", { project });
}

export async function mediaCacheStats(): Promise<MediaCacheStats> {
  if (!isTauriEnv()) return { files: 0, bytes: 0 };
  return invoke<MediaCacheStats>("media_cache_stats");
}

export async function clearMediaCache(): Promise<MediaCacheStats> {
  if (!isTauriEnv()) return { files: 0, bytes: 0 };
  return invoke<MediaCacheStats>("clear_media_cache");
}

export function errorMessage(err: unknown): string {
  return err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
}

export async function probePaths(paths: string[]): Promise<Asset[]> {
  if (!isTauriEnv()) return [];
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
