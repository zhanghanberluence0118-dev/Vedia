import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import {
  browserRenderSize,
  planBrowserRender,
  renderBrowser,
  type BrowserRenderMaxEdge,
} from "../src/lib/browserRender";
import { RenderJob } from "../src/lib/browserRenderJob";
import { buildRenderTimeline } from "../src/lib/browserRenderPlan";
import { blankProject } from "../src/store/useWorkbenchStore";
import type { Project } from "../src/types/vedia";

function sample() {
  return JSON.parse(readFileSync("public/samples/last-train/project.vedia.json", "utf8")) as Project;
}

test("取整以全片为基准，长时间线只用标记内的镜头和帧", () => {
  const p = blankProject();
  const scene = p.episodes[0].scenes[0];
  const [base] = scene.shots;
  scene.shots = Array.from({ length: 1200 }, (_, i) => ({
    ...base,
    id: String(i),
    number: i + 1,
    fallback_duration_us: 500_513,
  }));
  p.settings = { ...p.settings, width: 1080, height: 1920, aspect: "9:16", fps: "59.94" };
  expect(() => planBrowserRender(p)).toThrow(/60 秒.*I\/O/);
  const range = { startUs: 540_123_453, endUs: 600_123_453 };
  const before = JSON.stringify(p);
  const { plan, pictures, samples } = buildRenderTimeline(p, range);
  expect(JSON.stringify(p)).toEqual(before);
  const at = (us: number) => Math.round((us * 60_000) / 1_001_000_000);
  expect(plan).toEqual({
    width: 720,
    height: 1280,
    fps: 60_000 / 1001,
    frames: at(range.endUs) - at(range.startUs),
    durationUs: 60_000_000,
    placeholderCount: pictures.length,
    hasAudio: false,
  });
  expect(pictures.length).toBeLessThan(122);
  expect(pictures.reduce((n, clip) => n + clip.frames, 0)).toBe(plan.frames);
  expect(samples).toBe(60 * 48000);
});

test("分数帧率的跨镜选段保留原件入点，配乐沿用整集淡入淡出", () => {
  const p = sample();
  p.settings.fps = "30000/1001";
  const ep = p.episodes.find((ep) => ep.id === p.active_episode_id)!;
  const music = ep.bgm_clips[0];
  ep.bgm_clips = [
    {
      ...music,
      timeline_start_us: 3_000_000,
      trim_in_us: 300_000,
      trim_out_us: 2_100_000,
      fade_in_us: 1_800_000,
      fade_out_us: 900_000,
      muted: false,
      volume: 0.42,
    },
  ];
  const out = buildRenderTimeline(p, { startUs: 3_519_900, endUs: 4_200_200 });
  // 100 microseconds of the previous shot are audible but contain no whole frame.
  expect(out.pictures).toHaveLength(1);
  expect(out.pictures[0]).toMatchObject({ sourceFrame: 14, frames: 21, requiredEndUs: 1_160_200 });
  expect(out.plan.frames).toBe(21);
  expect(out.samples).toBe(32_655);
  expect(out.sounds.at(-1)).toMatchObject({
    start: 0,
    elapsed: 24_955,
    from: 39_355,
    head: 57_600,
    tail: 28_800,
    samples: 32_655,
    volume: 0.42,
  });
  expect(out.sounds.at(-1)?.asset.id).toBe(music.asset_id);
});

test("画面无需声音时，静音轨与不相交的过长含声视频不会阻止出片", () => {
  const p = sample();
  const ep = p.episodes[0];
  const first = ep.scenes[0].shots[0];
  const take = first.picture_takes.find((t) => t.id === first.active_picture_id)!;
  const asset = p.assets.find((a) => a.id === take.asset_id)!;
  asset.duration_us = 181_000_000;
  asset.has_audio = true;
  ep.bgm_clips.forEach((cue) => (cue.muted = true));
  for (const scene of ep.scenes)
    for (const s of scene.shots) for (const t of s.voice_takes) t.volume = 0;
  const range = { startUs: 0, endUs: 200_000 };
  take.muted = false;
  take.volume = 1;
  expect(() => planBrowserRender(p, range)).toThrow(/3 分钟/);
  expect(() => planBrowserRender(p, { startUs: 4_000_000, endUs: 5_000_000 })).not.toThrow();
  take.muted = true;
  expect(planBrowserRender(p, range)).toMatchObject({ frames: 5, hasAudio: false });
  asset.width = 8192;
  asset.height = 4096;
  expect(() => planBrowserRender(p, range)).toThrow(/分辨率/);
});

test("拒绝无效区间、受损引用、过窄画幅和不可编码的帧率", () => {
  const p = sample();
  for (const [startUs, endUs] of [
    [-1, 1e6],
    [1, 1],
    [2, 1],
    [0.2, 1e6],
    [0, 99e6],
    [0, Infinity],
  ])
    expect(() => planBrowserRender(p, { startUs, endUs })).toThrow(/范围/);
  expect(() => planBrowserRender(p, { startUs: 0, endUs: 1 })).toThrow(/不足一帧/);
  p.settings.fps = "120";
  expect(() => planBrowserRender(p)).toThrow(/60 fps/);
  p.settings.fps = "25";
  p.settings.width = 1;
  expect(() => planBrowserRender(p)).toThrow(/画幅/);
  p.settings.width = 1919;
  p.settings.height = 1079;
  expect(planBrowserRender(p)).toMatchObject({ width: 1280, height: 720 });
  p.episodes[0].scenes[0].shots[0].active_picture_id = "missing";
  expect(() => planBrowserRender(p)).toThrow(/选用/);
});

test("高清必须明确选择，横竖屏按实际画幅适配，不放大或将超限选段自动降档", async () => {
  for (const [width, height, w, h] of [
    [3840, 2160, 1920, 1080],
    [1080, 1920, 1080, 1920],
    [2160, 3840, 1080, 1920],
    [2048, 1536, 1440, 1080],
    [2160, 2160, 1080, 1080],
    [2560, 1080, 1920, 810],
    [853, 479, 852, 478],
  ])
    expect(browserRenderSize({ width, height }, 1920)).toEqual({ width: w, height: h });
  expect(browserRenderSize({ width: 2048, height: 2048 })).toEqual({ width: 1280, height: 1280 });
  for (const width of [0, -1, 0.1, Infinity, NaN, Number.MAX_SAFE_INTEGER])
    expect(() => browserRenderSize({ width, height: 1080 })).toThrow(/尺寸/);
  const p = blankProject();
  Object.assign(p.settings, { width: 3840, height: 2160, fps: "29.97" });
  p.episodes[0].scenes[0].shots[0].fallback_duration_us = 60_000_000;
  const full = planBrowserRender(p);
  expect(full).toMatchObject({ width: 1280, height: 720, frames: 1798 });
  expect(planBrowserRender(p, undefined, 1280)).toEqual(full);
  const cut = (endUs: number) => planBrowserRender(p, { startUs: 0, endUs }, 1920);
  expect(cut(20_000_000)).toMatchObject({ width: 1920, height: 1080, frames: 599 });
  expect(() => cut(20_000_001)).toThrow(/20 秒.*I\/O/);
  p.settings.fps = "59.94";
  expect(cut(10_010_000)).toMatchObject({ frames: 600 });
  expect(() => cut(10_030_000)).toThrow(/600 帧/);
  let reads = 0;
  const resolve = () => {
    reads++;
    return undefined;
  };
  await expect(renderBrowser(p, resolve, { maxEdge: 1920 })).rejects.toThrow(/高清/);
  for (const value of [0, 1080, 1921, NaN, Infinity, "1920", null]) {
    const maxEdge = value as BrowserRenderMaxEdge;
    expect(() => browserRenderSize(p.settings, maxEdge)).toThrow(/尺寸/);
    await expect(renderBrowser(p, resolve, { maxEdge })).rejects.toThrow(/尺寸/);
  }
  expect(reads).toBe(0);
});

test("编码超出内存预算立即终止等待，不再复制后续数据", async () => {
  const job = new RenderJob({});
  const pending = job.wait(new Promise<void>(() => {}), "timeout");
  const block = {
    byteLength: 96 * 1024 * 1024 + 1,
    copyTo() {
      throw new Error("unexpected copy");
    },
  } as unknown as EncodedVideoChunk;
  expect(job.packet(block)).toBeUndefined();
  await expect(pending).rejects.toThrow("96 MiB");
  expect(job.packet(block)).toBeUndefined();
});
