import type { Asset } from "../types/vedia";
import { copyDescription, type RenderJob } from "./browserRenderJob";
import { seekFrame, withMedia } from "./browserRenderMedia";
import { maxSourcePixels, type BrowserRenderPlan, type RenderTimeline } from "./browserRenderPlan";
import { frameAnchor } from "./browserRenderTiming";

export interface PicturePacket {
  at: number;
  key: boolean;
  data: Uint8Array<ArrayBuffer>;
  color?: VideoColorSpaceInit;
}

export const colorCodes = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "iec61966-2-1": 13 };

export function pictureConfig(
  { width, height, fps }: BrowserRenderPlan,
  mp4 = false,
): VideoEncoderConfig {
  const config: VideoEncoderConfig = {
    codec: "vp8",
    width,
    height,
    framerate: fps,
    latencyMode: "quality",
    bitrate: Math.round(Math.min(7_000_000, Math.max(500_000, width * height * fps * 0.16))),
  };
  if (mp4) {
    // Baseline AVC in display order. Select a level by macroblock limits.
    const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
    const level =
      blocks <= 3600 && blocks * fps <= 108_000 ? "1f" : blocks * fps <= 245_760 ? "28" : "2a";
    config.codec = "avc1.4200" + level;
    config.avc = { format: "avc" };
  }
  return config;
}

function paint(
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
  const w = Math.max(2, Math.round((width * scale) / 2) * 2);
  const h = Math.max(2, Math.round((height * scale) / 2) * 2);
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(source, (W - w) / 2, (H - h) / 2, w, h);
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

function capture(video: HTMLVideoElement) {
  if (video.readyState < 2) return;
  try {
    return new VideoFrame(video);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "InvalidStateError")) throw error;
  }
}

async function paintFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  job: RenderJob,
  message: string,
  target: number,
  previous?: number,
) {
  // A decoder under load can briefly return an empty or previous picture
  // after seeked. On WebKit, a frame may have no duration. Give a repeated
  // timestamp time to settle before accepting a legitimately held frame.
  for (const delay of [0, 4, 8, 16, 32, 64, 128]) {
    if (delay) await job.wait(new Promise<void>((done) => setTimeout(done, delay)), message);
    job.check();
    if (video.error) break;
    const frame = capture(video);
    if (!frame) continue;
    try {
      if (frame.duration) {
        if (frame.timestamp + frame.duration < target * 1e6 - 200) continue;
      } else if (
        delay < 16 &&
        (frame.timestamp === previous ||
          (previous === undefined && frame.timestamp < target * 1e6 - 1000))
      ) {
        continue;
      }
      if (paint(ctx, video, video.videoWidth, video.videoHeight, true)) return frame.timestamp;
    } finally {
      frame.close();
    }
  }
  throw new Error(message);
}

async function still(ctx: CanvasRenderingContext2D, asset: Asset, job: RenderJob) {
  const image = new Image();
  const url = URL.createObjectURL(job.source(asset));
  try {
    image.src = url;
    await job.wait(image.decode(), "无法解码图片「" + asset.file_name + "」。");
    paint(ctx, image, image.naturalWidth, image.naturalHeight);
  } finally {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

export async function renderPictures(
  timeline: RenderTimeline,
  job: RenderJob,
  config: VideoEncoderConfig,
) {
  const { plan, pictures } = timeline;
  const { fps, frames, width, height } = plan;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", {
    willReadFrequently: pictures.some((p) => p.asset?.kind === "video"),
  });
  if (!ctx) throw new Error("浏览器无法创建审片画布，请使用桌面版。");
  ctx.fillStyle = "#000";
  ctx.imageSmoothingQuality = "high";
  const message = "浏览器未能完整编码画面，请缩短选段或使用桌面版。";
  const packets: PicturePacket[] = [];
  let description = new Uint8Array(0);
  const at = (frame: number) => Math.round((frame * 1e6) / fps);
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const avc = metadata?.decoderConfig?.description;
      if (config.avc && avc) {
        const next = copyDescription(avc);
        if (
          description.length &&
          (description.length !== next.length || next.some((b, i) => b !== description[i]))
        )
          job.fail(message);
        description = next;
      }
      const data = job.packet(chunk);
      const expected = at(packets.length);
      if (!data || Math.abs(chunk.timestamp - expected) > 1) job.fail(message);
      else
        packets.push({
          at: expected,
          key: chunk.type === "key",
          data,
          color: metadata?.decoderConfig?.colorSpace,
        });
    },
    error: () => job.fail(message),
  });
  let index = 0;
  const first = plan.hasAudio ? 25 : 5;
  const keyInterval = Math.max(1, Math.round(fps));
  async function encode(cut: boolean) {
    await job.ready(encoder);
    const timestamp = at(index);
    const frame = new VideoFrame(canvas, { timestamp, duration: at(index + 1) - timestamp });
    try {
      encoder.encode(frame, { keyFrame: cut || index % keyInterval === 0 });
    } finally {
      frame.close();
    }
    index++;
    await job.step(first + ((95 - first) * index) / frames);
  }

  try {
    encoder.configure(config);
    for (const clip of pictures) {
      const { asset } = clip;
      if (asset?.kind === "video") {
        const message = "无法读取「" + asset.file_name + "」的选定画面，请检查文件或使用桌面版。";
        const anchor = await job.wait(frameAnchor(job.source(asset)), message);
        await withMedia(asset, job, async (video) => {
          if (video.duration * 1e6 + 1000 < clip.requiredEndUs) throw new Error(message);
          const stop = Math.min(video.duration, clip.sourceEndUs / 1e6);
          let last = -1;
          const initial = capture(video);
          let previous = initial?.timestamp;
          initial?.close();
          for (let i = 0; i < clip.frames; i++) {
            // Sample the CFR cell center from the source origin, matching
            // the desktop fps filter even when a VFR frame spans the cut.
            const center = (clip.sourceFrame + i + 0.5) / fps;
            const sample = Math.max(0, Math.min(stop, center) - 0.000001);
            const target = anchor ? anchor(sample) : sample;
            if (target !== last) {
              await seekFrame(video, target, job, message);
              if (Math.abs(video.currentTime - target) > 1 / fps) throw new Error(message);
              previous = await paintFrame(ctx, video, job, message, target, previous);
              last = target;
            }
            await encode(i === 0);
          }
        });
      } else {
        if (asset) await still(ctx, asset, job);
        else ctx.fillRect(0, 0, width, height);
        for (let i = 0; i < clip.frames; i++) await encode(i === 0);
      }
    }
    await job.wait(encoder.flush(), message, 45_000);
    if (packets.length !== frames || !packets[0]?.key) throw new Error(message);
    if (config.avc && (description.length < 7 || description[0] !== 1 || (description[4] & 3) !== 3))
      throw new Error("浏览器未返回 MP4 所需的 H.264 视频配置，请改用 WebM。");
    return { packets, description };
  } catch (error) {
    job.check();
    if (error instanceof DOMException) throw new Error(message);
    throw error;
  } finally {
    if (encoder.state !== "closed") encoder.close();
    canvas.width = canvas.height = 0;
  }
}
