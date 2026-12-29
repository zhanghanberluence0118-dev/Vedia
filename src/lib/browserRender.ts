import type { Project } from "../types/vedia";
import { opusConfig, renderSound } from "./browserRenderAudio";
import { pictureConfig, renderPictures } from "./browserRenderFrames";
import { RenderJob, type BrowserRenderOptions, type BrowserRenderResolver } from "./browserRenderJob";
import { buildRenderTimeline, type BrowserRenderPlan } from "./browserRenderPlan";
import { webm } from "./browserRenderWebm";

export {
  planBrowserRender,
  type BrowserRenderPlan,
  type BrowserRenderRange,
} from "./browserRenderPlan";
export type { BrowserRenderOptions, BrowserRenderResolver } from "./browserRenderJob";

async function checkSupport(plan: BrowserRenderPlan, job: RenderJob) {
  const video = "当前浏览器不支持 WebCodecs 的 VP8 视频编码，请换用支持的浏览器或桌面版。";
  if (
    typeof VideoEncoder === "undefined" ||
    typeof VideoEncoder.isConfigSupported !== "function" ||
    typeof VideoFrame === "undefined" ||
    !(await job.wait(VideoEncoder.isConfigSupported(pictureConfig(plan)), video)).supported
  )
    throw new Error(video);
  if (!plan.hasAudio) return;
  const audio = "当前浏览器不支持审片所需的 Opus 音频编码，请换用支持的浏览器或桌面版。";
  if (
    typeof AudioEncoder === "undefined" ||
    typeof AudioEncoder.isConfigSupported !== "function" ||
    typeof AudioData === "undefined" ||
    typeof OfflineAudioContext === "undefined" ||
    !(await job.wait(AudioEncoder.isConfigSupported(opusConfig), audio)).supported
  )
    throw new Error(audio);
}

/** Render only locally registered media. Never record a live player, fall
 * back to silent output or return a partial download after cancellation. */
export async function renderBrowser(
  project: Project,
  resolve: BrowserRenderResolver,
  options: BrowserRenderOptions = {},
): Promise<{ blob: Blob; extension: "webm" }> {
  const job = new RenderJob(options);
  const timeline = buildRenderTimeline(project, options.range);
  try {
    await job.step(0);
    await checkSupport(timeline.plan, job);
    await job.prepare(timeline, resolve);
    const sound = await renderSound(timeline, job);
    const pictures = await renderPictures(timeline, job);
    const blob = await webm(timeline.plan, pictures, sound, job);
    await job.step(100);
    return { blob, extension: "webm" };
  } finally {
    job.release();
  }
}
