import { assembleEpisode, indexAssets } from "../store/useWorkbenchStore";
import type { Asset, BgmClip, Project, ProjectSettings, Take } from "../types/vedia";
import { musicDuration, ramps } from "./audio";
import { validateProject } from "./projectValidation";
import { projectRate } from "./time";

export interface BrowserRenderRange {
  startUs: number;
  endUs: number;
}

export type BrowserRenderMaxEdge = 1280 | 1920;

/** Preview exactly the pixel dimensions that will go to the encoder.
 * The larger preset fits either orientation of a 1920 × 1080 frame. */
export function browserRenderSize(
  settings: Pick<ProjectSettings, "width" | "height">,
  maxEdge: BrowserRenderMaxEdge = 1280,
) {
  if (maxEdge !== 1280 && maxEdge !== 1920)
    throw new Error("审片尺寸无效，请选择长边上限 1280 或 1920 像素。");
  const w = settings?.width,
    h = settings?.height;
  if (
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    w <= 0 ||
    h <= 0 ||
    !Number.isSafeInteger(w * h)
  )
    throw new Error("工程画面尺寸无效，请检查宽度和高度。");
  const scale = Math.min(1, maxEdge / Math.max(w, h), maxEdge === 1920 ? 1080 / Math.min(w, h) : 1);
  const fit = (size: number) => Math.min(Math.floor(size / 2), Math.round((size * scale) / 2)) * 2;
  const width = fit(w),
    height = fit(h);
  if (width < 2 || height < 2) throw new Error("画幅太窄，无法生成审片视频。");
  return { width, height };
}

export interface BrowserRenderPlan {
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationUs: number;
  placeholderCount: number;
  hasAudio: boolean;
}

export const sampleRate = 48_000;
export const maxAudioUs = 180_000_000;
export const maxSourcePixels = 4096 * 4096;

export interface RenderPicture {
  asset: Asset | null;
  sourceFrame: number;
  sourceEndUs: number;
  requiredEndUs: number;
  frames: number;
  startUs: number;
  durationUs: number;
  shotIndex: number;
  dialogue: string;
  subtitle: boolean;
}

export interface RenderSound {
  asset: Asset;
  start: number;
  from: number;
  samples: number;
  volume: number;
  elapsed: number;
  total: number;
  head: number;
  tail: number;
  music: boolean;
}

export interface RenderTimeline {
  plan: BrowserRenderPlan;
  pictures: RenderPicture[];
  sounds: RenderSound[];
  samples: number;
  startUs: number;
  project?: Project;
}

// Round absolute boundaries first. A marked excerpt then uses the exact
// frame and sample offsets of a full render (media/graph.rs).
function clock(num: number, den: number) {
  const n = BigInt(num);
  const d = BigInt(den) * 1_000_000n;
  return (us: number) => Number((BigInt(us) * n + d / 2n) / d);
}
const sampleAt = clock(sampleRate, 1);

export function buildRenderTimeline(
  project: Project,
  range?: BrowserRenderRange,
  maxEdge: BrowserRenderMaxEdge = 1280,
  mode: "movie" | "audio" = "movie",
): RenderTimeline {
  validateProject(project);
  const shots = assembleEpisode(project);
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  if (!ep || !shots.length) throw new Error("本集没有镜头，无法导出。");
  const last = shots[shots.length - 1];
  const length = last.timeline_start_us + last.duration_us;
  const { startUs, endUs } = range ?? { startUs: 0, endUs: length };
  if (
    !Number.isSafeInteger(startUs) ||
    !Number.isSafeInteger(endUs) ||
    startUs < 0 ||
    startUs >= endUs ||
    endUs > length
  )
    throw new Error("导出范围无效，请在本集内选择入点和出点。");
  const durationUs = endUs - startUs;
  if (durationUs > 60_000_000)
    throw new Error("浏览器单次最多导出 60 秒。请用 I/O 标记入点和出点后导出选段，或使用桌面版。");
  const [num, den] = projectRate(project.settings.fps).split("/").map(Number);
  const fps = num / den;
  if (!(fps >= 1 && fps <= 60)) throw new Error("浏览器审片支持 1 至 60 fps，请改用桌面版。");
  const frameAt = clock(num, den);
  const frames = frameAt(endUs) - frameAt(startUs);
  if (frames < 1) throw new Error("导出范围不足一帧，请延长选段。");
  const { width, height } = browserRenderSize(project.settings, maxEdge);
  if (maxEdge === 1920 && (durationUs > 20_000_000 || frames > 600))
    throw new Error("高清审片单次最多 20 秒、600 帧。请用 I/O 缩短选段、改用标准尺寸或使用桌面版。");
  const origin = sampleAt(startUs);
  const samples = sampleAt(endUs) - origin;
  const pictures: RenderPicture[] = [];
  const sounds: RenderSound[] = [];
  let placeholderCount = 0;

  function mix(asset: Asset, take: Take | BgmClip, at: number, duration: number, music = false) {
    if (take.muted || !take.volume || !asset.has_audio) return;
    const begin = sampleAt(at);
    const start = Math.max(begin, origin);
    const elapsed = start - begin;
    const from = sampleAt(take.trim_in_us) + elapsed;
    const end = Math.min(origin + samples, sampleAt(at + duration));
    const count = Math.min(end - start, sampleAt(take.trim_out_us) - from);
    if (count <= 0) return;
    // WAV can be decoded in short windows. Other audio-only sources are
    // checked after sniffing their container, not by trusting an extension.
    if (asset.kind === "video" && asset.duration_us > maxAudioUs)
      throw new Error("「" + asset.file_name + "」含有超过 3 分钟的音频，请先缩短原文件或使用桌面版。");
    const { head, tail } = "timeline_start_us" in take ? ramps(take, duration) : { head: 0, tail: 0 };
    sounds.push({
      asset: { ...asset },
      start: start - origin,
      from,
      samples: count,
      volume: take.volume,
      elapsed,
      total: sampleAt(duration),
      head: sampleAt(head),
      tail: sampleAt(tail),
      music,
    });
  }

  for (const [shotIndex, shot] of shots.entries()) {
    const at = shot.timeline_start_us;
    const until = at + shot.duration_us;
    if (until <= startUs || at >= endUs) continue;
    const begin = Math.max(startUs, at);
    const count = frameAt(Math.min(endUs, until)) - frameAt(begin);
    if (count < 1 && at >= startUs && until <= endUs)
      throw new Error("「" + shot.title + "」在当前帧率下不足一帧。");
    const picture = shot.picture_asset;
    const take = shot.picture_take;
    // A sound check uses the exact export cues without loading visual-only files.
    if (mode === "movie" && count > 0) {
      if (picture && (picture.width ?? 0) * (picture.height ?? 0) > maxSourcePixels)
        throw new Error("「" + picture.file_name + "」分辨率过高，请使用较小的原件或桌面版。");
      if (!picture) placeholderCount++;
      pictures.push({
        asset: picture && { ...picture },
        sourceFrame: frameAt(take?.trim_in_us ?? 0) + frameAt(begin) - frameAt(at),
        sourceEndUs: take?.trim_out_us ?? 0,
        requiredEndUs: take
          ? Math.min(take.trim_out_us, take.trim_in_us + (Math.min(endUs, until) - at))
          : 0,
        frames: count,
        startUs: at,
        durationUs: shot.duration_us,
        shotIndex,
        dialogue: shot.dialogue_text,
        subtitle: shot.subtitle_enabled,
      });
    }
    if (picture && take) mix(picture, take, at, shot.duration_us);
    if (shot.voice_asset && shot.voice_take)
      mix(shot.voice_asset, shot.voice_take, at, shot.duration_us);
  }
  const assets = indexAssets(project.assets);
  for (const cue of ep.bgm_clips)
    mix(assets.get(cue.asset_id)!, cue, cue.timeline_start_us, musicDuration(cue, length), true);
  if (sounds.reduce((n, cue) => n + cue.samples, 0) > 1800 * sampleRate)
    throw new Error("重叠的音轨过多，请缩短选段或使用桌面版。");
  return {
    plan: { width, height, fps, frames, durationUs, placeholderCount, hasAudio: sounds.length > 0 },
    pictures,
    sounds,
    samples,
    startUs,
    project,
  };
}

export function planBrowserRender(
  project: Project,
  range?: BrowserRenderRange,
  maxEdge?: BrowserRenderMaxEdge,
): BrowserRenderPlan {
  return buildRenderTimeline(project, range, maxEdge).plan;
}
