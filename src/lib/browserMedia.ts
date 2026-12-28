import { uid } from "./time";
import type { Asset, AssetKind } from "../types/vedia";

const AUDIO_EXT = /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|bmp)$/i;
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;

export function inferKindFromName(fileName: string): AssetKind {
  if (AUDIO_EXT.test(fileName)) return "audio";
  if (IMAGE_EXT.test(fileName)) return "image";
  return "video";
}

export function isSupportedMediaName(fileName: string): boolean {
  return AUDIO_EXT.test(fileName) || IMAGE_EXT.test(fileName) || VIDEO_EXT.test(fileName);
}

function pickFiles(options: { directory?: boolean; accept: string; multiple?: boolean }): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = options.accept;
    input.multiple = options.multiple ?? true;
    if (options.directory) {
      input.setAttribute("webkitdirectory", "");
      input.setAttribute("directory", "");
    }
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}

export async function pickBrowserMedia(options?: {
  directory?: boolean;
  mode?: "video" | "audio" | "mixed";
}): Promise<File[]> {
  const mode = options?.mode ?? "mixed";
  const accept =
    mode === "audio"
      ? "audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
      : mode === "video"
        ? "video/*,image/*,.mp4,.mov,.mkv,.webm,.png,.jpg,.jpeg,.webp"
        : "video/*,audio/*,image/*,.mp4,.mov,.mkv,.webm,.mp3,.wav,.m4a,.aac,.flac,.ogg,.png,.jpg,.jpeg,.webp";
  const files = await pickFiles({
    directory: options?.directory,
    accept,
    multiple: true,
  });
  return files.filter((file) => isSupportedMediaName(file.name));
}

function loadMediaDuration(url: string, kind: AssetKind): Promise<{
  duration_us: number;
  width: number | null;
  height: number | null;
}> {
  return new Promise((resolve, reject) => {
    if (kind === "image") {
      const image = new Image();
      image.onload = () =>
        resolve({
          duration_us: 3_000_000,
          width: image.naturalWidth || null,
          height: image.naturalHeight || null,
        });
      image.onerror = () => reject(new Error("无法读取图片"));
      image.src = url;
      return;
    }
    const element = document.createElement(kind === "audio" ? "audio" : "video");
    element.preload = "metadata";
    element.onloadedmetadata = () => {
      const duration = Number.isFinite(element.duration) ? element.duration : 0;
      resolve({
        duration_us: Math.max(100_000, Math.round(duration * 1_000_000) || 3_000_000),
        width: kind === "video" ? (element as HTMLVideoElement).videoWidth || null : null,
        height: kind === "video" ? (element as HTMLVideoElement).videoHeight || null : null,
      });
    };
    element.onerror = () => reject(new Error("无法读取媒体元数据"));
    element.src = url;
  });
}

export async function probeBrowserFiles(files: File[]): Promise<Asset[]> {
  const assets: Asset[] = [];
  for (const file of files) {
    const kind = inferKindFromName(file.name);
    const url = URL.createObjectURL(file);
    try {
      const meta = await loadMediaDuration(url, kind);
      assets.push({
        id: uid(),
        source_path: url,
        file_name: file.name,
        kind,
        duration_us: meta.duration_us,
        width: meta.width,
        height: meta.height,
        has_audio: kind !== "image",
        thumbnail_path: kind === "image" ? url : null,
        fps: null,
      });
    } catch {
      URL.revokeObjectURL(url);
    }
  }
  return assets;
}
