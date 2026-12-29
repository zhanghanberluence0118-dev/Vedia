import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openThreeShots } from "./episode";

async function openExample(page: Page) {
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await expect
    .poll(() => page.locator(".viewer-canvas video").evaluate((el: HTMLVideoElement) => el.readyState))
    .toBeGreaterThanOrEqual(2);
}

test("修改工程时保留独听和缩放，重新打开同一工程时恢复全混与适合窗口", async ({ page }) => {
  await openExample(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("监视器视图").click();
  await page.getByRole("menuitem", { name: "放大至 2 倍" }).click();
  await button("调音台").click();
  await button("独听配乐").click();
  await button("关闭调音台").click();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().updateProjectMeta({ name: "末班车 · 修改" });
  });
  const canvas = page.locator(".viewer-canvas");
  await expect(button("退出独听")).toBeVisible();
  await expect(canvas).toHaveAttribute("data-scale", "2");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    s.loadProject(structuredClone(s.project), null);
  });
  await expect(button("退出独听")).toHaveCount(0);
  await expect(canvas).toHaveAttribute("data-scale", "1");
  await button("调音台").click();
  await expect(button("全混监听")).toHaveAttribute("aria-pressed", "true");
});

// Give one of the existing silent sample shots production sound. Use a
// finalized seekable file so both WebKit and Chromium can play the fixture.
function withLocationSound() {
  const dir = mkdtempSync(join(tmpdir(), "vedia-playback-"));
  try {
    const output = join(dir, "sound.webm");
    const media = "public/samples/last-train/media/";
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-threads",
      "1",
      "-i",
      media + "5.mp4",
      "-i",
      media + "rain.wav",
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-threads",
      "1",
      "-vf",
      "scale=320:-2",
      "-c:v",
      "libvpx",
      "-deadline",
      "realtime",
      "-c:a",
      "libopus",
      "-shortest",
      output,
    ]);
    return readFileSync(output).toString("base64");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("一次播放跨过空镜，延迟入点的配乐、配音和有声视频都能启动", async ({ page }) => {
  await openExample(page);
  await page.evaluate(async (bytes) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    const shots = project.episodes[0].scenes.flatMap((s) => s.shots);
    shots[1].picture_takes = [];
    shots[1].active_picture_id = null;
    shots[1].fallback_duration_us = 3520000;
    const video = project.assets.find((a) => a.id === "5");
    video.source_path = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], { type: "video/webm" }),
    );
    video.has_audio = true;
    const voice = { ...shots[2].picture_takes[0], id: "late", asset_id: "tick", trim_out_us: 3000000 };
    shots[2].voice_takes = [voice];
    shots[2].active_voice_id = voice.id;
    store.getState().loadProject(project, null);
    const starts: Record<string, number[]> = {};
    document.addEventListener(
      "playing",
      (e) => {
        const el = e.target;
        if (!(el instanceof HTMLMediaElement)) return;
        const id = project.assets.find((a) => a.source_path === el.currentSrc)?.id;
        if (id) (starts[id] ??= []).push(store.getState().playheadUs);
      },
      true,
    );
    Object.assign(window, { starts });
  }, withLocationSound());
  await page.getByRole("button", { name: "播放", exact: true }).click();
  // Evaluating or polling from Playwright renews WebKit's transient user
  // activation. No script injection until after both late cuts have played.
  await page.waitForTimeout(8350);
  const result = await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const media = Array.from(
      document.querySelectorAll<HTMLMediaElement>(".viewer-stage audio,.viewer-canvas video"),
    );
    const audible = media.filter((e) => !e.paused && !e.muted && e.volume > 0);
    return {
      starts: (window as unknown as { starts: Record<string, number[]> }).starts,
      playing: s.isPlaying,
      audible: audible
        .map((e) => s.project.assets.find((a) => a.source_path === e.currentSrc)?.id)
        .sort(),
    };
  });
  expect(result.playing).toBeTruthy();
  expect(result.starts.rail[0]).toBeGreaterThanOrEqual(6440000);
  expect(result.starts.tick.some((t) => t >= 7040000)).toBeTruthy();
  expect(result.starts["5"][0]).toBeGreaterThanOrEqual(7040000);
  expect(result.audible).toEqual(["5", "rail", "rain", "tick"]);
  await page.keyboard.press("k");
  const players = page.locator(".viewer-stage audio,.viewer-canvas video");
  await expect
    .poll(() =>
      players.evaluateAll(async (els: HTMLMediaElement[]) => {
        const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
        const s = store.getState();
        const starts: Record<string, number> = { rain: 0, rail: 6440000, tick: 7040000, "5": 7040000 };
        return els.filter((e) => {
          const id = s.project.assets.find((a) => a.source_path === e.currentSrc)?.id;
          const target = (s.playheadUs - starts[id]) / 1e6;
          return e.paused && Math.abs(e.currentTime - target) < 0.01;
        }).length;
      }),
    )
    .toBe(4);
  await page.keyboard.press("Space");
  await expect
    .poll(() =>
      players.evaluateAll((els: HTMLMediaElement[]) => els.filter((e) => !e.paused && !e.muted).length),
    )
    .toBe(4);
});

test("顺序片段复用播放器，远处音轨不取源，卸载后释放声音", async ({ page }) => {
  await openExample(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    const ep = p.episodes[0];
    const [rain, tick, rail] = ep.bgm_clips;
    ep.bgm_clips = [
      rain,
      rail,
      ...Array.from({ length: 80 }, (_, i) => ({
        ...tick,
        id: "repeat-" + i,
        timeline_start_us: i * 120000,
        trim_out_us: tick.trim_in_us + 120000,
        fade_in_us: 0,
        fade_out_us: 0,
      })),
    ];
    store.getState().loadProject(p, null);
  });
  const audio = page.locator(".viewer-stage audio");
  await expect(audio).toHaveCount(2);
  await page.keyboard.press("Space");
  await expect(audio).toHaveCount(3);
  await expect(page.locator(".viewer-stage audio:not([src])")).toHaveCount(1);
  const old = await audio.elementHandles();
  await page.waitForTimeout(430);
  for (const el of old) expect(await el.evaluate((a) => a.isConnected)).toBe(true);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().loadProject(blankProject(), null);
  });
  await expect(audio).toHaveCount(0);
  for (const el of old)
    await expect
      .poll(() => el.evaluate((a: HTMLAudioElement) => [a.paused, a.hasAttribute("src"), a.readyState]))
      .toEqual([true, false, 0]);
});

test("全程无声的空镜不创建音视频播放器", async ({ page }) => {
  await openThreeShots(page);
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await expect(page.locator(".viewer-stage audio,.viewer-canvas video")).toHaveCount(0);
});

test("播放权限拒绝时停止重试，手动恢复后正常出声", async ({ page }) => {
  await openExample(page);
  await page.evaluate(() => {
    const original = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement) {
        HTMLMediaElement.prototype.play = original;
        return Promise.reject(new DOMException("blocked", "NotAllowedError"));
      }
      return original.call(this);
    };
  });
  await page.keyboard.press("Space");
  await expect(page.getByText(/浏览器阻止了媒体播放/)).toBeVisible();
  await expect(page.getByRole("button", { name: "播放", exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await expect
    .poll(() =>
      page
        .locator(".viewer-stage audio")
        .first()
        .evaluate((e: HTMLAudioElement) => !e.paused && e.currentTime > 0),
    )
    .toBe(true);
});

test("同一轮裁剪并定位时，旧画面不会按过期入点跳回再折返", async ({ page }) => {
  await openExample(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setPlayheadUs(1360000);
  });
  const video = page.locator(".viewer-canvas video");
  const settled = () =>
    video.evaluate(
      (v: HTMLVideoElement) =>
        v.readyState >= 2 && !v.seeking && Math.abs(v.currentTime - 1.36) < 0.001,
    );
  await expect.poll(settled).toBe(true);
  const targets = await video.evaluate(async (v: HTMLVideoElement) => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const shot = assembleEpisode(s.project)[0];
    const targets: number[] = [];
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
    // An extra seek to zero may hang the decoder even if the final time
    // appears correct. Record requests on this one element for a single turn.
    Object.defineProperty(v, "currentTime", {
      ...time,
      set(value: number) {
        targets.push(value);
        time.set!.call(v, value);
      },
    });
    try {
      s.updateTake(shot.shot_id, "picture", shot.picture_take.id, { trim_in_us: s.playheadUs });
      s.selectShot(shot.shot_id, true);
      await new Promise(requestAnimationFrame);
      return targets;
    } finally {
      Reflect.deleteProperty(v, "currentTime");
    }
  });
  expect(targets.filter((t) => Math.abs(t - 1.36) > 0.001)).toEqual([]);
  await expect.poll(settled).toBe(true);
});
