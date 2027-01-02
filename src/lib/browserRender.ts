import type { Project } from "../types/vedia";
import { aacDelay, noAac, renderAac } from "./browserRenderAac";
import { opusConfig, renderSound } from "./browserRenderAudio";
import { pictureConfig, renderPictures } from "./browserRenderFrames";
import { RenderJob, type BrowserRenderOptions, type BrowserRenderResolver } from "./browserRenderJob";
import { mp4 } from "./browserRenderMp4";
import { buildRenderTimeline, type BrowserRenderPlan } from "./browserRenderPlan";
import { webm } from "./browserRenderWebm";

export {
  browserRenderSize,
  planBrowserRender,
  type BrowserRenderMaxEdge,
  type BrowserRenderPlan,
  type BrowserRenderRange,
} from "./browserRenderPlan";
export type { BrowserRenderOptions, BrowserRenderResolver } from "./browserRenderJob";

const noAvc = "当前浏览器无法按此画幅和帧率编码 H.264，请改用 WebM 或桌面版 MP4。";

async function checkVideo(plan: BrowserRenderPlan, job: RenderJob, avc: boolean) {
  const config = pictureConfig(plan, avc);
  const message = avc
    ? noAvc
    : "当前浏览器不支持 WebCodecs 的 VP8 视频编码，请换用支持的浏览器或桌面版。";
  if (
    typeof VideoEncoder === "undefined" ||
    typeof VideoEncoder.isConfigSupported !== "function" ||
    typeof VideoFrame === "undefined" ||
    !(await job.wait(VideoEncoder.isConfigSupported(config), message)).supported
  )
    throw new Error(message);
  return config;
}

async function checkOpus(job: RenderJob) {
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

export type BrowserMp4Support = { supported: true } | { supported: false; reason: string };

/** Test a real encode at the proposed output size without opening user media. */
export async function checkBrowserMp4(
  plan: BrowserRenderPlan,
  signal?: AbortSignal,
): Promise<BrowserMp4Support> {
  const job = new RenderJob({ signal });
  let reason = noAvc;
  try {
    const config = await checkVideo(plan, job, true);
    const frames = 3;
    await renderPictures(
      {
        plan: { ...plan, frames, hasAudio: false },
        pictures: [
          {
            asset: null,
            sourceFrame: 0,
            sourceEndUs: 0,
            requiredEndUs: 0,
            frames,
            startUs: 0,
            durationUs: 0,
            shotIndex: 0,
            dialogue: "",
            subtitle: false,
          },
        ],
        sounds: [],
        samples: 0,
        startUs: 0,
        project: {
          schema_version: 2,
          id: "probe",
          name: "",
          created_at: new Date(0).toISOString(),
          updated_at: new Date(0).toISOString(),
          settings: {
            width: plan.width,
            height: plan.height,
            aspect: "9:16",
            fps: "25/1",
            audio_sample_rate: 48000,
          },
          assets: [],
          episodes: [],
          active_episode_id: "",
        },
      },
      job,
      config,
    );
    if (plan.hasAudio) {
      reason = noAac;
      await aacDelay(signal);
    }
    return { supported: true };
  } catch {
    if (signal?.aborted) job.check();
    return { supported: false, reason };
  } finally {
    job.release();
  }
}

type RenderFile<T = "webm" | "mp4"> = { blob: Blob; extension: T };
export function renderBrowser(
  project: Project,
  resolve: BrowserRenderResolver,
  options?: BrowserRenderOptions & { format?: "webm" },
): Promise<RenderFile<"webm">>;
export function renderBrowser(
  project: Project,
  resolve: BrowserRenderResolver,
  options: BrowserRenderOptions & { format: "mp4" },
): Promise<RenderFile<"mp4">>;
export function renderBrowser(
  project: Project,
  resolve: BrowserRenderResolver,
  options: BrowserRenderOptions,
): Promise<RenderFile>;
/** Render only locally registered media. Never record a live player, fall
 * back to silent output or return a partial download after cancellation. */
export async function renderBrowser(
  project: Project,
  resolve: BrowserRenderResolver,
  options: BrowserRenderOptions = {},
): Promise<RenderFile> {
  const job = new RenderJob(options);
  const timeline = buildRenderTimeline(project, options.range, options.maxEdge);
  const rate = project.settings.fps;
  const extension = options.format ?? "webm";
  if (extension !== "webm" && extension !== "mp4") throw new Error("请选择 WebM 或 MP4。");
  try {
    await job.step(0);
    const config = await checkVideo(timeline.plan, job, extension === "mp4");
    let delay: number | null = null;
    if (timeline.plan.hasAudio) {
      if (extension === "mp4") delay = await aacDelay(options.signal);
      else await checkOpus(job);
    }
    await job.prepare(timeline, resolve);
    let blob: Blob;
    if (extension === "mp4") {
      const sound = delay === null ? null : await renderAac(timeline, job, delay);
      const pictures = await renderPictures(timeline, job, config);
      blob = await mp4(timeline, rate, pictures, sound, job);
    } else {
      const sound = await renderSound(timeline, job);
      const pictures = await renderPictures(timeline, job, config);
      blob = await webm(timeline.plan, pictures.packets, sound, job);
    }
    await job.step(100);
    return { blob, extension };
  } finally {
    job.release();
  }
}
