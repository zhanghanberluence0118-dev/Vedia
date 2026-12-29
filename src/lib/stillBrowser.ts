import { RenderJob, type BrowserRenderResolver } from "./browserRenderJob";
import {
  captureFrame,
  initialFramePts,
  matchesRelativePts,
  paintPicture,
  seekFrame,
  withMedia,
} from "./browserRenderMedia";
import { maxSourcePixels } from "./browserRenderPlan";
import { pictureTiming, type FrameAnchor } from "./browserRenderTiming";
import type { StillPlan } from "./still";

const invalid = "无法读取原片中的这一帧，请检查素材是否完整，或使用桌面版。";
const badSize = "原片尺寸无效或超过 4096 × 4096 总像素，请改用桌面版。";

async function movie(ctx: CanvasRenderingContext2D, frame: StillPlan, job: RenderJob) {
  if (typeof VideoFrame !== "function")
    throw Error("此浏览器无法核验视频帧，请换用支持 VideoFrame 的浏览器或桌面版。");
  const { asset, sample } = frame;
  const original = job.source(asset);
  const clock = await job.wait(pictureTiming(original), invalid);
  const read = (anchor?: FrameAnchor) => async (video: HTMLVideoElement) => {
    if (video.videoWidth * video.videoHeight > maxSourcePixels) throw Error(badSize);
    const duration = clock.movieSeconds ?? video.duration;
    if (duration + 0.001 < sample) throw Error("原片已短于所选位置，请检查素材或重新连接。");
    const time = Math.max(0, Math.min(sample, duration - 0.000001));
    const point = anchor ? anchor(time) : time;
    const pause = (ms: number) => job.wait(new Promise<void>((done) => setTimeout(done, ms)), invalid);

    // A reordered MP4 may report a nonzero timestamp for its first frame
    // in WebKit. Establish the origin before moving to the requested cell.
    if (video.currentTime >= video.duration - 0.000001) await seekFrame(video, 0, job, invalid);
    const origin = await initialFramePts(video, job, invalid, true);
    // A camera may begin recording picture after the audio clock starts.
    // A pre-roll seek can be clamped to that first visible frame with no
    // seeked event. Use the already decoded picture through this interval.
    const start = video.currentTime;
    const target = Math.max(start, point);
    await seekFrame(video, target, job, invalid);
    for (const delay of [0, 4, 12, 32, 64, 128]) {
      if (delay) await pause(delay);
      job.check();
      const current = captureFrame(video, invalid);
      if (!current) continue;
      try {
        if (
          Math.abs(video.currentTime - target) > 0.005 &&
          !matchesRelativePts(current, origin, target)
        )
          continue;
        const at = target * 1e6;
        if (current.duration) {
          // Duration-bearing frames carry media PTS, including track delay.
          const pts = current.timestamp;
          if ((pts !== origin && pts > at + 200) || pts + current.duration < at - 200) continue;
        } else {
          if (origin == null || current.timestamp - origin > at + 200) continue;
          // A held frame may genuinely span the whole selected interval.
          // Wait for a stale first picture to settle before accepting it.
          if (current.timestamp === origin && target > start + 0.001001 && (anchor || delay < 128))
            continue;
        }
        if (paintPicture(ctx, video, video.videoWidth, video.videoHeight, true)) return;
      } finally {
        current.close();
      }
    }
    throw Error(invalid);
  };
  if (clock.source !== original) {
    try {
      return await withMedia(asset, job, read(clock.anchor), clock.source);
    } catch {
      job.check();
    }
  }
  await withMedia(asset, job, read(clock.originalAnchor));
}

/** Keep decoder ownership here. A contact sheet can copy the live canvas
 * directly without encoding and decoding a separate PNG for each tile. */
export async function withStillCanvas<T>(
  frame: StillPlan,
  resolve: BrowserRenderResolver,
  signal: AbortSignal | undefined,
  consume: (canvas: HTMLCanvasElement, job: RenderJob) => T | Promise<T>,
): Promise<T> {
  const { asset, width, height } = frame;
  if ((asset.width ?? 0) * (asset.height ?? 0) > maxSourcePixels) throw Error(badSize);
  const job = new RenderJob({ signal });
  const canvas = document.createElement("canvas");
  try {
    await job.preparePicture(asset, resolve, frame.sample);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: asset.kind === "video" });
    if (!ctx) throw Error("浏览器无法创建当前画幅的 PNG 画布。");
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#000";
    if (asset.kind === "image") {
      const image = new Image();
      const url = URL.createObjectURL(job.source(asset));
      try {
        image.src = url;
        await job.wait(image.decode(), "无法解码原图「" + asset.file_name + "」。");
        paintPicture(ctx, image, image.naturalWidth, image.naturalHeight);
      } finally {
        image.removeAttribute("src");
        URL.revokeObjectURL(url);
      }
    } else await movie(ctx, frame, job);
    job.check();
    // Await before releasing the surface, including asynchronous encoders.
    return await consume(canvas, job);
  } finally {
    canvas.width = canvas.height = 0;
    job.release();
  }
}

/** Decode the original into a detached, full project-size PNG surface.
 * No player, proxy, monitor overlays, audio or video encoder is involved. */
export function renderStill(frame: StillPlan, resolve: BrowserRenderResolver, signal?: AbortSignal) {
  return withStillCanvas(frame, resolve, signal, async (canvas, job) => {
    const failure = "浏览器未能生成 PNG，请检查画幅或改用桌面版。";
    const png = await job.wait(
      new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png")),
      failure,
    );
    if (!png?.size || png.type !== "image/png") throw Error(failure);
    return png;
  });
}
