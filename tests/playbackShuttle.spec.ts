import { expect, test } from "@playwright/test";

test("倒放和正放校时等待在途定位，暂停与短循环立即对准", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { syncMedia } = await import("/src/components/AudioClip.tsx");
    let current = 1;
    const requests: number[] = [];
    const el = {
      readyState: 1,
      paused: true,
      ended: false,
      seeking: false,
      muted: false,
      volume: 1,
      playbackRate: 1,
      get currentTime() {
        return current;
      },
      set currentTime(value: number) {
        requests.push(value);
        current = value;
        this.seeking = true;
      },
      pause() {
        this.paused = true;
      },
      play() {
        this.paused = false;
        return Promise.resolve();
      },
    };
    syncMedia(el, 0.95, true, 1, -1);
    syncMedia(el, 0.9, true, 1, -1);
    el.seeking = false;
    syncMedia(el, 0.83, true, 1, -2);
    syncMedia(el, 0.79, false, 1);
    el.seeking = false;
    syncMedia(el, 0.79, true, 1);
    syncMedia(el, 1.1, true, 1);
    syncMedia(el, 1.28, true, 1);
    syncMedia(el, 1.04, true, 1);
    return requests;
  });
  expect(result).toEqual([0.95, 0.83, 0.79, 1.1, 1.04]);
});

test("实片 J 倒放不空转音轨，K 停稳后 L 恢复，拖动、片尾和逐帧对准", async ({ page }) => {
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setPlayheadUs(6.08e6);
  });
  const players = page.locator(".viewer-stage audio,.viewer-canvas video");
  await expect
    .poll(() =>
      players.evaluateAll(
        (els: HTMLMediaElement[]) => els.filter((el) => !el.seeking && el.readyState >= 2).length,
      ),
    )
    .toBe(3);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const probe = { audio: 0, frames: [] as number[] };
    Object.assign(window, { probe });
    document.addEventListener(
      "seeking",
      (e) => {
        if (e.target instanceof HTMLAudioElement && store.getState().playbackRate < 0) probe.audio++;
      },
      true,
    );
    // Use presented frames, not currentTime. Some engines coalesce seeks,
    // and the requested position can change while the picture is frozen.
    const video = document.querySelector<HTMLVideoElement>(".viewer-canvas video")!;
    function frame(_: number, info: VideoFrameCallbackMetadata) {
      if (store.getState().playbackRate < 0) probe.frames.push(info.mediaTime);
      video.requestVideoFrameCallback(frame);
    }
    video.requestVideoFrameCallback(frame);
  });
  const key = (k: string) => page.keyboard.press(k);
  await key("j");
  await page.waitForTimeout(1250);
  await key("k");
  const probe = await page.evaluate(
    () => (window as unknown as { probe: { audio: number; frames: number[] } }).probe,
  );
  expect(probe.audio).toBe(0);
  expect(probe.frames.length).toBeGreaterThan(1);
  expect(probe.frames[0] - probe.frames[probe.frames.length - 1]).toBeGreaterThan(0.15);
  await expect
    .poll(() =>
      players.evaluateAll(async (els: HTMLMediaElement[]) => {
        const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
        const s = store.getState();
        const starts: Record<string, number> = { rain: 0, tick: 3.52, "4": 3.52 - 0.48 };
        return els.filter((el) => {
          const id = s.project.assets.find((a) => a.source_path === el.currentSrc)?.id;
          const target = s.playheadUs / 1e6 - starts[id];
          return !el.seeking && el.paused && Math.abs(el.currentTime - target) < 0.01;
        }).length;
      }),
    )
    .toBe(3);
  await key("l");
  await expect
    .poll(() =>
      players.evaluateAll((els: HTMLMediaElement[]) => els.filter((e) => !e.paused && !e.muted).length),
    )
    .toBe(3);
  const seek = page.getByRole("slider", { name: "预览播放位置" });
  const rect = (await seek.boundingBox())!;
  const y = rect.y + rect.height / 2;
  await page.mouse.move(rect.x + rect.width * 0.2, y);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width + 1, y, { steps: 12 });
  await page.mouse.up();
  const video = page.locator(".viewer-canvas video");
  const landed = (target: number) =>
    expect
      .poll(() =>
        video.evaluate((v: HTMLVideoElement, time) => {
          return v.paused && !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - time) < 0.001;
        }, target),
      )
      .toBe(true);
  await landed(3.96);
  // The out point is exclusive. One step back still shows the final frame.
  await key("Comma");
  await landed(3.96);
  await key("Comma");
  await landed(3.92);
  await key("Period");
  await landed(3.96);
});
