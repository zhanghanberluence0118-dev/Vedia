import { convertFileSrc, invoke } from "@tauri-apps/api/core";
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

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function toPlayableUrl(localPath: string | null | undefined): string | null {
  if (!localPath) return null;
  if (localPath.startsWith("http://") || localPath.startsWith("https://") || localPath.startsWith("blob:")) {
    return localPath;
  }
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
      video_encoder: "h264_videotoolbox",
      hardware_accelerated: true,
    };
  }
  return invoke<ToolchainStatus>("get_toolchain_status");
}

export async function createProjectRemote(name: string, aspect: string, fps: string): Promise<Project> {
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
  existingPath: string | null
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
  mode: "video" | "audio"
): Promise<Asset[]> {
  const filters =
    mode === "video"
      ? [{ name: "视频与图片", extensions: ["mp4", "mov", "mkv", "webm", "m4v", "png", "jpg", "jpeg", "webp"] }]
      : [{ name: "音频文件", extensions: ["mp3", "wav", "m4a", "aac", "flac", "ogg"] }];

  const selected = await open({
    title: mode === "video" ? "选择 AI 抽卡视频/图片（零拷贝直读）" : "选择配音或 BGM 音频",
    multiple: true,
    filters,
  });
  if (!selected) return [];
  const paths = Array.isArray(selected) ? selected : [selected];
  if (paths.length === 0) return [];
  return invoke<Asset[]>("probe_local_files", { paths });
}

export async function parseStoryboardScript(text: string): Promise<Scene[]> {
  if (!isTauriEnv()) {
    return [];
  }
  return invoke<Scene[]>("parse_storyboard_script", { text });
}

export async function exportMp4Dialog(project: Project): Promise<Mp4ExportResult | null> {
  const outputPath = await save({
    title: "导出 H.264 MP4 成片",
    defaultPath: `${project.name}.mp4`,
    filters: [{ name: "MP4 视频", extensions: ["mp4"] }],
  });
  if (!outputPath) return null;
  return invoke<Mp4ExportResult>("export_mp4_cmd", { project, outputPath });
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
