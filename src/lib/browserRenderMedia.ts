import type { Asset } from "../types/vedia";
import { mountFrameDecoder } from "./browserMediaFrame";
import { maxSourcePixels } from "./browserRenderPlan";
import type { RenderJob } from "./browserRenderJob";

async function event(
  el: HTMLVideoElement,
  name: "loadedmetadata" | "seeked",
  start: () => void,
  job: RenderJob,
  message: string,
) {
  let cleanup = () => {};
  try {
    await job.wait(
      new Promise<void>((resolve, reject) => {
        const ok = () => resolve();
        const bad = () => reject();
        el.addEventListener(name, ok);
        el.addEventListener("error", bad);
        cleanup = () => {
          el.removeEventListener(name, ok);
          el.removeEventListener("error", bad);
        };
        start();
      }),
      message,
    );
  } finally {
    cleanup();
  }
}

export function seekFrame(video: HTMLVideoElement, seconds: number, job: RenderJob, message: string) {
  if (video.error) throw new Error(message);
  if (Math.abs(video.currentTime - seconds) < 0.000001 && video.readyState >= 2) return;
  return event(
    video,
    "seeked",
    () => {
      video.currentTime = seconds;
    },
    job,
    message,
  );
}

/** WebKit may leave currentTime at zero after a successful seek. Only
 * trust a durationless frame if the initial PTS and the requested time
 * independently locate the same picture. A B-frame origin can be nonzero. */
export function matchesRelativePts(
  frame: Pick<VideoFrame, "duration" | "timestamp">,
  originUs: number | undefined,
  targetSeconds: number,
) {
  return (
    !frame.duration &&
    originUs != null &&
    Math.abs(frame.timestamp - originUs - targetSeconds * 1e6) <= 200
  );
}

export function captureFrame(video: HTMLVideoElement, message: string) {
  if (video.error) throw new Error(message);
  if (video.seeking || video.readyState < 2) return;
  try {
    return new VideoFrame(video);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "InvalidStateError"))
      throw new Error(message);
  }
}

/** Establish the decoder clock before seeking. Stills need an origin to
 * verify a single frame. A movie can also compare consecutive timestamps. */
export async function initialFramePts(
  video: HTMLVideoElement,
  job: RenderJob,
  message: string,
  waitForFrame = false,
) {
  const pause = (ms: number) => job.wait(new Promise<void>((done) => setTimeout(done, ms)), message);
  for (const delay of [0, 8, 16, 32, 64, 128, 256, 512]) {
    if (delay) await pause(delay);
    const first = captureFrame(video, message);
    if (!first) {
      if (!waitForFrame) return;
      continue;
    }
    const { timestamp, duration } = first;
    first.close();
    // On WebKit an immediate seek in the loadedmetadata callback can
    // interrupt WebM demuxing even if the first frame is already visible.
    if (!delay && !duration) await pause(8);
    return timestamp;
  }
}

// Keep only one native decoder open and release its URL even if cancellation
// interrupts a pending metadata read, frame seek or encoder wait.
export async function withMedia<T>(
  asset: Asset,
  job: RenderJob,
  read: (video: HTMLVideoElement) => Promise<T>,
  file = job.source(asset),
) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  // Seek as soon as the container clock is available. Eagerly decoding
  // the beginning of a large Blob can make a later marked range unseekable.
  video.preload = "metadata";
  const unmount = mountFrameDecoder(video);
  const error = "无法读取「" + asset.file_name + "」的画面或时长，请检查文件或改用桌面版。";
  let url = "";
  try {
    url = URL.createObjectURL(file);
    await event(
      video,
      "loadedmetadata",
      () => {
        video.src = url;
      },
      job,
      error,
    );
    if (!Number.isFinite(video.duration)) await seekFrame(video, 1e10, job, error);
    if (!(video.duration > 0) || !Number.isFinite(video.duration)) throw new Error(error);
    return await read(video);
  } finally {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } finally {
      unmount();
      if (url) URL.revokeObjectURL(url);
    }
  }
}

// Keep the movie and still on the same display-pixel geometry. Draw
// the paused element after checking its timestamp. WebKit VideoFrame
// snapshots can omit the track rotation and expose unrotated pixels.
export function paintPicture(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement,
  width: number,
  height: number,
  verify = false,
) {
  if (!width || !height || width * height > maxSourcePixels)
    throw new Error("画面尺寸无效或分辨率过高，请更换原文件或使用桌面版。");
  const W = ctx.canvas.width,
    H = ctx.canvas.height;
  const scale = Math.min(W / width, H / height);
  // Even dimensions for movies, clamped for a custom odd PNG canvas.
  const fit = (axis: number, bound: number) =>
    Math.min(bound, Math.max(2, Math.round((axis * scale) / 2) * 2));
  const w = fit(width, W),
    h = fit(height, H);
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(source, Math.floor((W - w) / 2), Math.floor((H - h) / 2), w, h);
  // The seek event may precede the first drawable pixel. A genuine black
  // frame still has an opaque alpha channel. A transparent image is valid.
  if (verify && !ctx.getImageData(W / 2, H / 2, 1, 1).data[3]) {
    const line = ctx.getImageData(0, H / 2, W, 1).data;
    if (!line.some((v, i) => i % 4 === 3 && v)) return false;
  }
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = "source-over";
  return true;
}
