import type { Asset, AssetKind } from "../types/vedia";
import { uid } from "./time";
import { waveform } from "./browserMediaWaveform";

type Register = (blob: Blob) => string;
type Metadata = Omit<Asset, "file_name" | "source_path" | "kind" | "id">;
const unsupported = "浏览器无法解码，请检查文件是否完整，或换用支持的格式。";

// Local pickers report platform-specific MIME types, or none at all. Only
// send recognized binary containers to a decoder. In particular never open
// a playlist, SVG, web link or directory disguised as a media file.
async function source(file: File, kind: AssetKind) {
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const h = String.fromCharCode(...bytes);
  const at = (s: string, i = 0) => h.startsWith(s, i);
  const iso = ["ftyp", "moov", "wide", "free", "mdat", "skip"].some((key) => at(key, 4));
  let type = "";
  if (kind === "image") {
    if (at("\x89PNG\r\n\x1a\n")) type = "image/png";
    else if (at("\xff\xd8\xff")) type = "image/jpeg";
    else if (at("RIFF") && at("WEBP", 8)) type = "image/webp";
    else if (at("BM")) type = "image/bmp";
  } else if (kind === "video") {
    if (iso) type = /\.mov$/i.test(file.name) ? "video/quicktime" : "video/mp4";
    else if (at("\x1aE\xdf\xa3")) type = /\.mkv$/i.test(file.name) ? "video/x-matroska" : "video/webm";
    else if (at("RIFF") && at("AVI ", 8)) type = "video/x-msvideo";
  } else {
    if ((at("RIFF") || at("RF64")) && at("WAVE", 8)) type = "audio/wav";
    else if (iso) type = "audio/mp4";
    else if (at("OggS")) type = "audio/ogg";
    else if (at("fLaC")) type = "audio/flac";
    else if (at("ID3") || (bytes[0] === 255 && (bytes[1] & 224) === 224))
      type = /\.aac$/i.test(file.name) ? "audio/aac" : "audio/mpeg";
  }
  if (!type) throw new Error("内容与所选类型不符，请选择本地媒体文件。");
  return file.type === type ? file : file.slice(0, file.size, type);
}

function waitForMedia(el: HTMLMediaElement | HTMLImageElement, url: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let sampled = false,
      endRequested = false;
    const events = ["load", "loadedmetadata", "loadeddata", "durationchange", "seeked", "canplay"];
    const cleanup = () => {
      signal.removeEventListener("abort", fail);
      el.removeEventListener("error", fail);
      for (const name of events) el.removeEventListener(name, check);
    };
    function fail() {
      cleanup();
      reject(new Error(unsupported));
    }
    function check() {
      if (el instanceof HTMLImageElement) {
        if (!el.naturalWidth || !el.naturalHeight) return fail();
      } else {
        if (!el.readyState || el.seeking) return;
        if (!Number.isFinite(el.duration)) {
          // MediaRecorder / streamed WebM may have no duration element.
          // Seeking to the end prompts the browser to resolve its time range.
          if (!endRequested) {
            endRequested = true;
            try {
              el.currentTime = 1e10;
            } catch {
              fail();
            }
          }
          return;
        }
        if (el.readyState < 2) return;
        if (el instanceof HTMLVideoElement) {
          if (!el.videoWidth || !el.videoHeight) return fail();
          if (!sampled) {
            sampled = true;
            const at = Math.min(1, el.duration / 5);
            try {
              el.currentTime = at;
            } catch {
              return fail();
            }
            if (el.seeking) return;
          }
        }
      }
      cleanup();
      resolve();
    }
    signal.addEventListener("abort", fail, { once: true });
    el.addEventListener("error", fail);
    for (const name of events) el.addEventListener(name, check);
    el.src = url;
  });
}

function hasAudio(el: HTMLMediaElement) {
  const tracks = el as HTMLMediaElement & {
    audioTracks?: { length: number };
    mozHasAudio?: boolean;
    webkitAudioDecodedByteCount?: number;
  };
  if (tracks.audioTracks) return tracks.audioTracks.length > 0;
  if (tracks.mozHasAudio !== undefined) return tracks.mozHasAudio;
  return (tracks.webkitAudioDecodedByteCount ?? 0) > 0;
}

async function poster(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  type = "image/png",
) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    draw(ctx);
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.84));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function picture(el: HTMLVideoElement | HTMLImageElement, width: number, height: number) {
  const scale = Math.min(1, 360 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return poster(
    w,
    h,
    (ctx) => ctx.drawImage(el, 0, 0, w, h),
    el instanceof HTMLVideoElement ? "image/jpeg" : "image/png",
  );
}

async function waveImage(file: Blob, seconds: number, signal: AbortSignal) {
  const peaks = await waveform(file, seconds, signal);
  if (!peaks || signal.aborted) return null;
  return poster(peaks.length * 2, 64, (ctx) => {
    // The transparent, monochrome waveform is also used by the timeline.
    ctx.fillStyle = "white";
    for (let i = 0; i < peaks.length; i++) {
      const h = Math.max(1, Math.round(Math.sqrt(peaks[i]) * 32));
      ctx.fillRect(i * 2, 32 - h, 2, h * 2);
    }
  });
}

async function inspect(
  file: Blob,
  url: string,
  kind: AssetKind,
  register: Register,
  signal: AbortSignal,
): Promise<Metadata> {
  const el =
    kind === "image"
      ? new Image()
      : kind === "video"
        ? document.createElement("video")
        : document.createElement("audio");
  if (el instanceof HTMLMediaElement) {
    el.muted = true;
    el.preload = "auto";
    if (el instanceof HTMLVideoElement) el.playsInline = true;
  }
  try {
    await waitForMedia(el, url, signal);
    const seconds = el instanceof HTMLImageElement ? 3 : el.duration;
    const duration_us = Math.round(seconds * 1e6);
    if (!Number.isSafeInteger(duration_us) || duration_us < 100_000)
      throw new Error("时长无效，请至少保留 0.1 秒。");
    const width =
      el instanceof HTMLImageElement
        ? el.naturalWidth
        : el instanceof HTMLVideoElement
          ? el.videoWidth
          : null;
    const height =
      el instanceof HTMLImageElement
        ? el.naturalHeight
        : el instanceof HTMLVideoElement
          ? el.videoHeight
          : null;
    const has_audio = kind === "audio" || (el instanceof HTMLVideoElement && hasAudio(el));
    const thumbnail =
      el instanceof HTMLAudioElement
        ? await waveImage(file, seconds, signal)
        : await picture(el, width!, height!);
    const thumbnail_path = thumbnail ? register(thumbnail) : kind === "image" ? url : null;
    return { duration_us, width, height, has_audio, thumbnail_path };
  } finally {
    el.removeAttribute("src");
    if (el instanceof HTMLMediaElement) {
      el.pause();
      el.load();
    }
  }
}

export async function probeBrowserAsset(
  file: File,
  kind: AssetKind,
  reserve: Register,
  signal: AbortSignal,
): Promise<Asset> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = window.setTimeout(stop, 20_000);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.onabort = () => reject(new Error("读取超时，请检查文件或换用其他格式。"));
  });
  const register = (blob: Blob) => {
    if (controller.signal.aborted) throw new DOMException("已取消", "AbortError");
    return reserve(blob);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const bytes = await Promise.race([source(file, kind), aborted]);
    const source_path = register(bytes);
    const meta = await Promise.race([
      inspect(bytes, source_path, kind, register, controller.signal),
      aborted,
    ]);
    return { id: uid(), kind, file_name: file.name, source_path, ...meta };
  } catch (error) {
    const message =
      error instanceof Error && !(error instanceof DOMException) ? error.message : unsupported;
    throw new Error(`「${file.name}」${message}本批未导入。`);
  } finally {
    controller.signal.onabort = null;
    signal.removeEventListener("abort", stop);
    window.clearTimeout(timer);
  }
}
