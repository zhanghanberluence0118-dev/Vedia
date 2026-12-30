import type { Asset } from "../types/vedia";
import { renderSound } from "./browserRenderAudio";
import { pictureConfig, renderPictures } from "./browserRenderFrames";
import { RenderJob } from "./browserRenderJob";
import { maxSourcePixels, sampleRate, type RenderTimeline } from "./browserRenderPlan";
import { pictureTiming } from "./browserRenderTiming";
import { webm } from "./browserRenderWebm";

const unavailable = "浏览器无法同时播放这段画面和同期声，请在桌面版生成轻量预览。";

/**
 * A local AV decoder can expose both tracks, then deadlock before it
 * reports duration. Only for a confirmed stall, recreate a small, playable
 * preview on the source clock. The original remains the project asset.
 */
export async function cameraPreview(
  file: Blob,
  name: string,
  width: number,
  height: number,
  signal: AbortSignal,
  onProgress?: (percent: number) => void,
) {
  const job = new RenderJob({ signal, onProgress });
  try {
    if (!width || !height || width * height > maxSourcePixels || file.size > 32 * 1024 * 1024)
      throw Error();
    const clock = await job.wait(pictureTiming(file), unavailable);
    if (clock.source === file || !clock.movieSeconds || clock.movieSeconds > 30) throw Error();
    const durationUs = Math.round(clock.movieSeconds * 1e6);
    const fps = clock.fps && clock.fps >= 1 && clock.fps <= 60 ? clock.fps : 25;
    const frames = Math.round((durationUs * fps) / 1e6);
    if (!frames || durationUs < 100000) throw Error();
    const scale = Math.min(1, 960 / Math.max(width, height), 540 / Math.min(width, height));
    const fit = (px: number) => Math.max(2, Math.round((px * scale) / 2) * 2);
    const asset: Asset = {
      id: "camera",
      source_path: "camera",
      file_name: name,
      kind: "video",
      width,
      height,
      duration_us: durationUs,
      has_audio: true,
      thumbnail_path: null,
    };
    const samples = Math.round((durationUs * sampleRate) / 1e6);
    const timeline: RenderTimeline = {
      plan: {
        fps,
        frames,
        durationUs,
        width: fit(width),
        height: fit(height),
        placeholderCount: 0,
        hasAudio: true,
      },
      samples,
      pictures: [{ asset, frames, sourceFrame: 0, sourceEndUs: durationUs, requiredEndUs: durationUs }],
      sounds: [
        { asset, start: 0, from: 0, volume: 1, samples, elapsed: 0, total: samples, head: 0, tail: 0 },
      ],
    };
    await job.prepare(timeline, () => file);
    const sound = await renderSound(timeline, job);
    if (!sound) throw Error();
    const video = await renderPictures(timeline, job, pictureConfig(timeline.plan));
    const blob = await webm(timeline.plan, video.packets, sound, job);
    job.check();
    return { blob, durationUs };
  } catch {
    if (signal.aborted) throw new DOMException("已取消预览", "AbortError");
    throw new Error(unavailable);
  } finally {
    job.release();
  }
}
