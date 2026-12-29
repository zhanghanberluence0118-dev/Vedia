import type { Asset, AssetKind } from "../types/vedia";
import { cacheBrowserPreview } from "./browserMedia";
import { uid } from "./time";
import { drawDecodedFrame, frameRetryMs, mountFrameDecoder } from "./browserMediaFrame";
import { waveform } from "./browserMediaWaveform";
import { verifyWebmDuration } from "./browserMediaWebm";

type Register = (blob: Blob) => string;
type Metadata = Omit<Asset, "file_name" | "source_path" | "kind" | "id">;
const unsupported = "浏览器无法解码，请检查文件是否完整，或换用支持的格式。";

// Local pickers report platform-specific MIME types, or none at all. Only
// send recognized binary containers to a decoder. In particular never open
// a playlist, SVG, web link or directory disguised as a media file.
export async function mediaSource(file: File, kind: AssetKind) {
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

const posterTime = (video: HTMLVideoElement) => Math.min(1, video.duration / 5);

class StalledCamera extends Error {
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    super("无法同时读取画面与同期声。");
  }
}

function waitForMedia(
  el: HTMLMediaElement | HTMLImageElement,
  url: string,
  signal: AbortSignal,
  detectStall: boolean,
) {
  return new Promise<void>((resolve, reject) => {
    let sampled = false,
      endRequested = false;
    let readyForSeek = false;
    let settle: number | undefined;
    const events = ["load", "loadedmetadata", "loadeddata", "durationchange", "seeked", "canplay"];
    const stall =
      detectStall && el instanceof HTMLVideoElement
        ? window.setTimeout(() => {
            if (el.readyState || !el.videoWidth || !el.videoHeight || !hasAudio(el) || el.error) return;
            cleanup();
            reject(new StalledCamera(el.videoWidth, el.videoHeight));
          }, 1000)
        : undefined;
    const cleanup = () => {
      window.clearTimeout(stall);
      window.clearTimeout(settle);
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
        if (el instanceof HTMLVideoElement && el.duration >= 0.1) {
          if (!el.videoWidth || !el.videoHeight) return fail();
          if (!sampled) {
            // WebKit can complete a seek made inside its first loadeddata
            // callback without replacing the opening pixels. Let the decoder
            // finish presenting that frame before requesting the poster.
            if (!readyForSeek && "audioTracks" in el) {
              settle ??= window.setTimeout(() => {
                readyForSeek = true;
                check();
              }, 8);
              return;
            }
            sampled = true;
            try {
              el.currentTime = posterTime(el);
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
  if (tracks.webkitAudioDecodedByteCount !== undefined) return tracks.webkitAudioDecodedByteCount > 0;
}

async function poster(
  width: number,
  height: number,
  signal: AbortSignal,
  draw: (ctx: CanvasRenderingContext2D, attempt: number) => void | boolean,
  type = "image/png",
) {
  if (signal.aborted) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  let cancel: (() => void) | undefined;
  let retry: number | undefined;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    return await new Promise<Blob | null>((resolve, reject) => {
      cancel = () => resolve(null);
      signal.addEventListener("abort", cancel, { once: true });
      const sample = (attempt: number) => {
        if (signal.aborted) return resolve(null);
        try {
          if (draw(ctx, attempt) === false) {
            const delay = frameRetryMs[attempt];
            if (delay == null) return resolve(null);
            retry = window.setTimeout(() => sample(attempt + 1), delay);
          } else canvas.toBlob(resolve, type, 0.84);
        } catch (error) {
          reject(error);
        }
      };
      sample(0);
    });
  } finally {
    window.clearTimeout(retry);
    if (cancel) signal.removeEventListener("abort", cancel);
    canvas.width = canvas.height = 0;
  }
}

async function picture(
  el: HTMLVideoElement | HTMLImageElement,
  width: number,
  height: number,
  file: Blob,
  signal: AbortSignal,
) {
  const scale = Math.min(1, 360 / Math.max(width, height));
  // Reuse small stills directly. Re-encoding every thumbnail in a batch
  // otherwise costs an extra rendering frame and a second object URL each.
  if (el instanceof HTMLImageElement && scale === 1 && file.size <= 128 * 1024) return null;
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return poster(
    w,
    h,
    signal,
    (ctx, attempt) =>
      el instanceof HTMLVideoElement
        ? drawDecodedFrame(el, ctx, posterTime(el) * 1e6, attempt)
        : ctx.drawImage(el, 0, 0, w, h),
    el instanceof HTMLVideoElement || file.type === "image/jpeg" ? "image/jpeg" : "image/png",
  );
}

async function waveImage(file: Blob, seconds: number, signal: AbortSignal) {
  const peaks = await waveform(file, seconds, signal);
  if (!peaks || signal.aborted) return null;
  return poster(peaks.length * 2, 64, signal, (ctx) => {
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
  detectStall = true,
): Promise<Metadata> {
  if (signal.aborted) throw new DOMException("已取消", "AbortError");
  const el =
    kind === "image"
      ? new Image()
      : kind === "video"
        ? document.createElement("video")
        : document.createElement("audio");
  if (el instanceof HTMLMediaElement) {
    el.muted = true;
    // WebKit can fail the first seek on large local videos if an eager
    // download is already in flight. Audio inspection still needs its data.
    el.preload = el instanceof HTMLVideoElement && url.startsWith("blob:") ? "metadata" : "auto";
    if (el instanceof HTMLVideoElement) el.playsInline = true;
  }
  const unmount = el instanceof HTMLVideoElement ? mountFrameDecoder(el) : undefined;
  // A cancelled canvas encode or audio decode may still be running in the
  // browser. Don't keep its source and decoder alive until it calls back.
  const release = () => {
    el.removeAttribute("src");
    if (el instanceof HTMLMediaElement) {
      el.pause();
      el.load();
    }
    unmount?.();
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    await waitForMedia(el, url, signal, detectStall && file.size <= 32 * 1024 * 1024);
    const seconds = el instanceof HTMLImageElement ? 3 : el.duration;
    const duration_us = Math.round(seconds * 1e6);
    if (!Number.isSafeInteger(duration_us) || duration_us < 100_000)
      throw new Error("时长无效，请至少保留 0.1 秒。");
    if (file.type === "video/webm" || file.type === "video/x-matroska")
      await verifyWebmDuration(file, seconds);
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
    const has_audio = el instanceof HTMLMediaElement ? (hasAudio(el) ?? kind === "audio") : false;
    if (kind === "audio" && !has_audio) throw new Error("未检测到可播放的音轨。");
    const thumbnail =
      el instanceof HTMLAudioElement
        ? await waveImage(file, seconds, signal)
        : await picture(el, width!, height!, file, signal);
    const thumbnail_path = thumbnail ? register(thumbnail) : kind === "image" ? url : null;
    return { duration_us, width, height, has_audio, thumbnail_path };
  } finally {
    signal.removeEventListener("abort", release);
    if (!signal.aborted) release();
  }
}

export async function probeBrowserAsset(
  file: File,
  kind: AssetKind,
  reserve: Register,
  signal: AbortSignal,
  onPreview?: (percent: number) => void,
): Promise<Asset> {
  if (signal.aborted) throw new DOMException("已取消", "AbortError");
  const controller = new AbortController();
  const stop = () => controller.abort();
  let timer = window.setTimeout(stop, 20_000);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.onabort = () => reject(new Error("读取超时，请检查文件或换用其他格式。"));
  });
  const register = (blob: Blob) => {
    if (controller.signal.aborted) throw new DOMException("已取消", "AbortError");
    return reserve(blob);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const bytes = await Promise.race([mediaSource(file, kind), aborted]);
    const source_path = register(bytes);
    let meta: Metadata;
    try {
      meta = await Promise.race([
        inspect(bytes, source_path, kind, register, controller.signal),
        aborted,
      ]);
    } catch (error) {
      if (!(error instanceof StalledCamera) || controller.signal.aborted) throw error;
      const { width, height } = error;
      window.clearTimeout(timer);
      timer = window.setTimeout(stop, 90_000);
      onPreview?.(0);
      const { cameraPreview } = await Promise.race([import("./browserCameraPreview"), aborted]);
      const { blob, durationUs } = await Promise.race([
        cameraPreview(bytes, file.name, width, height, controller.signal, onPreview),
        aborted,
      ]);
      const url = URL.createObjectURL(blob);
      try {
        // Validate both tracks in the actual playback engine before the
        // batch can commit. Never advertise a silent or unplayable proxy.
        const result = await Promise.race([
          inspect(blob, url, "video", register, controller.signal, false),
          aborted,
        ]);
        if (!result.has_audio || Math.abs(result.duration_us - durationUs) > 50000)
          throw new Error(unsupported);
        if (controller.signal.aborted) throw error;
        cacheBrowserPreview(source_path, blob);
        meta = { ...result, width, height, duration_us: durationUs };
      } finally {
        URL.revokeObjectURL(url);
      }
    }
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
