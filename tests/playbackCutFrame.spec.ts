import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Keep the two code paths deterministic on CI runners of different sizes.
async function profile(page: Page, memory = 8, cores = 4) {
  await page.addInitScript(
    ({ memory, cores }) => {
      Object.defineProperties(navigator, {
        deviceMemory: { configurable: true, value: memory },
        hardwareConcurrency: { configurable: true, value: cores },
      });
    },
    { memory, cores },
  );
}

test("监视器首帧不采信过期像素，低帧率的覆盖区间以帧时长为准", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { drawDecodedFrame } = await import("/src/lib/browserMediaFrame.ts");
    const Original = window.VideoFrame;
    let timestamp = 80000,
      duration: number | null = null,
      closed = 0;
    const video = { readyState: 3, seeking: false };
    const context = {
      canvas: { width: 10, height: 10 },
      drawImage() {},
      getImageData() {
        return { data: [0, 0, 0, 255] };
      },
    };
    const strict = { requireFresh: true, initialTimestamp: 80000 };
    const sample = (at: number, policy: unknown = strict) =>
      drawDecodedFrame(video, context, at, policy);
    try {
      Object.assign(window, {
        VideoFrame: class {
          timestamp = timestamp;
          duration = duration;
          close() {
            closed++;
          }
        },
      });
      const late = [
        sample(560000),
        sample(40000),
        sample(560000, 3),
        sample(80000, { requireFresh: true }),
      ];
      timestamp = 640000;
      const fresh = [sample(560000), sample(520000), sample(600000)];
      timestamp = 0;
      duration = 500000;
      const slow = [sample(480000), sample(500000)];
      Object.assign(window, { VideoFrame: undefined });
      const fallback = [sample(880000), sample(880000, 3)];
      return { late, fresh, slow, fallback, closed };
    } finally {
      Object.assign(window, { VideoFrame: Original });
    }
  });
  expect(result).toEqual({
    late: [false, false, true, false],
    fresh: [true, false, false],
    slow: [true, false],
    fallback: [false, true],
    closed: 9,
  });
});

function frameFixture(file: string) {
  // At 25 fps, only frame 12 (480 ms) is green. Loading the source before
  // the trim shows red. An off-by-one seek past it shows blue.
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=red:s=320x180:r=25:d=4,drawbox=w=iw:h=ih:t=fill:color=lime:enable='eq(n,12)',drawbox=w=iw:h=ih:t=fill:color=blue:enable='gt(n,12)'",
    "-threads",
    "1",
    "-c:v",
    "libx264",
    "-g",
    "25",
    "-bf",
    "2",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    file,
  ]);
}

test("下一镜预读精确入点，只显示匹配的那一帧，临时播放器及时释放", async ({ page }, info) => {
  await profile(page);
  const file = info.outputPath("入点.mp4");
  frameFixture(file);
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await page.evaluate(async (bytes) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    const video = project.assets.find((a) => a.id === "4");
    video.source_path = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], { type: "video/mp4" }),
    );
    video.width = 320;
    video.height = 180;
    store.getState().loadProject(project, null);
  }, readFileSync(file).toString("base64"));

  const frame = page.locator(".viewer-content > canvas");
  const prepared = () =>
    expect
      .poll(() =>
        frame.evaluate((c: HTMLCanvasElement) => {
          if (c.width !== 320 || !c.hidden) return false;
          const [r, g, b] = c.getContext("2d")!.getImageData(10, 10, 1, 1).data;
          return g > 190 && r < 40 && b < 40;
        }),
      )
      .toBe(true);
  const video = page.locator(".viewer-content video");
  const landed = (seconds: number, channel: number) =>
    expect
      .poll(() =>
        video.evaluate(
          (v: HTMLVideoElement, { seconds, channel }) => {
            if (v.seeking || v.readyState < 2 || Math.abs(v.currentTime - seconds) > 0.001)
              return false;
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(v, 0, 0, 1, 1);
            return ctx.getImageData(0, 0, 1, 1).data[channel] > 190;
          },
          { seconds, channel },
        ),
      )
      .toBe(true);
  await prepared();
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
  await frame.evaluate((c: HTMLCanvasElement) => {
    const shown: number[] = [];
    Object.assign(window, { shown });
    new MutationObserver(() => {
      if (!c.hidden) shown.push(c.getContext("2d")!.getImageData(10, 10, 1, 1).data[1]);
    }).observe(c, { attributes: true, attributeFilter: ["hidden"] });
  });
  const shown = () => page.evaluate(() => (window as unknown as { shown: number[] }).shown);
  await page.keyboard.press("ArrowRight");
  await landed(0.48, 1);
  await expect(frame).toBeHidden();
  expect((await shown())[0]).toBeGreaterThan(190);
  await page.keyboard.press("ArrowLeft");
  await prepared();

  // The preloaded picture belongs to the old trim. An edit and a jump in
  // the same turn must leave the new cut entirely to the program player.
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const shot = assembleEpisode(s.project)[1];
    s.updateTake(shot.shot_id, "picture", shot.picture_take.id, { trim_in_us: 880000 });
    s.selectShot(shot.shot_id, true);
  });
  await landed(0.88, 2);
  expect(await shown()).toHaveLength(1);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().loadProject(blankProject(), null);
  });
  await expect(
    page.locator(".viewer-content video,.viewer-content canvas,[data-frame-decoder]"),
  ).toHaveCount(0);
});

test("高分辨率和快进不并开解码器，预读途中切换工程也会撤销", async ({ page }) => {
  await profile(page);
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    Object.assign(
      p.assets.find((a) => a.id === "4"),
      { width: 3840, height: 2160 },
    );
    store.getState().loadProject(p, null);
    const probe = { opened: 0, cancel: false };
    Object.assign(window, { probe });
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement) || !node.matches("[data-frame-decoder]")) continue;
          probe.opened++;
          if (probe.cancel) store.getState().loadProject(blankProject(), null);
        }
    }).observe(document.body, { childList: true });
  });
  const requests = () =>
    page.evaluate(() => (window as unknown as { probe: { opened: number } }).probe.opened);
  await page.waitForTimeout(420);
  expect(await requests()).toBe(0);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    Object.assign(
      p.assets.find((a) => a.id === "4"),
      { width: 1280, height: 720 },
    );
    store.getState().loadProject(p, null);
    store.getState().shuttle(1);
    store.getState().shuttle(1);
  });
  await page.waitForTimeout(460);
  expect(await requests()).toBe(0);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    (window as unknown as { probe: { cancel: boolean } }).probe.cancel = true;
    store.getState().setIsPlaying(false);
  });
  await expect.poll(requests).toBe(1);
  await expect(
    page.locator(".viewer-content video,.viewer-content canvas,[data-frame-decoder]"),
  ).toHaveCount(0);
});

test("低内存或双核设备只用节目播放器，切镜仍停在正确入点", async ({ page }) => {
  await profile(page, 4, 8);
  await page.addInitScript(() => {
    const probe = { opened: 0 };
    Object.assign(window, { probe });
    new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          if (node instanceof HTMLElement && node.matches("[data-frame-decoder]")) probe.opened++;
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    Object.defineProperties(navigator, {
      deviceMemory: { value: 8 },
      hardwareConcurrency: { value: 2 },
    });
  });
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() =>
      page
        .locator(".viewer-content video")
        .evaluate(
          (v: HTMLVideoElement) =>
            !v.seeking && v.readyState >= 2 && Math.abs(v.currentTime - 0.48) < 0.001,
        ),
    )
    .toBe(true);
  await page.waitForTimeout(400);
  expect(
    await page.evaluate(() => (window as unknown as { probe: { opened: number } }).probe.opened),
  ).toBe(0);
});

test("循环在镜内折返时，预读 I 点加原片入点，结束循环即丢弃旧画面", async ({ page }, info) => {
  await profile(page);
  const file = info.outputPath("首帧.mp4");
  frameFixture(file);
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await page.evaluate(async (bytes) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    const scenes = p.episodes[0].scenes;
    const shots = scenes[0].shots;
    for (const id of ["1", "4"]) {
      const a = p.assets.find((a) => a.id === id);
      const data = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
      Object.assign(a, {
        width: 320,
        height: 180,
        duration_us: 4_000_000,
        source_path: URL.createObjectURL(new Blob([data], { type: "video/mp4" })),
      });
    }
    // The actual first frame of the shot is red, the target is green,
    // and the corresponding frame at an ordinary forward cut is blue.
    Object.assign(shots[0].picture_takes[0], { trim_in_us: 160_000, trim_out_us: 1_280_000 });
    shots[1].picture_takes[0].trim_in_us = 600_000;
    store.getState().loadProject(p, null);
  }, readFileSync(file).toString("base64"));
  const sheet = page.locator(".viewer-content > canvas");
  await sheet.evaluate(async (c: HTMLCanvasElement) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const hits: { t: number; r: number; g: number; b: number }[] = [];
    Object.assign(window, { loopHits: hits });
    new MutationObserver(() => {
      if (c.hidden || !c.width) return;
      const [r, g, b] = c.getContext("2d")!.getImageData(10, 10, 1, 1).data;
      hits.push({ t: store.getState().playheadUs, r, g, b });
    }).observe(c, { attributes: true, attributeFilter: ["hidden"] });
    const s = store.getState();
    s.setPlayheadUs(320_000);
    s.setMark("in");
    s.setPlayheadUs(2_480_000);
    s.setMark("out");
    s.playMarked();
  });
  const hits = () =>
    page.evaluate(() => (window as any).loopHits as { t: number; r: number; g: number; b: number }[]);
  const returns = async () => (await hits()).filter((h) => h.t < 1_120_000);
  await expect
    .poll(async () => (await returns()).length, { timeout: 11_000 })
    .toBeGreaterThanOrEqual(2);
  for (const h of await returns()) {
    expect(h.t).toBeGreaterThanOrEqual(320_000);
    expect(h.t).toBeLessThan(520_000);
    expect(h.g).toBeGreaterThan(190);
    expect(h.r + h.b).toBeLessThan(80);
  }
  // Wait for the next green wrap to be prepared, then leave the loop via
  // an explicit seek to the same shot's red opening, in one update.
  await page.waitForFunction(
    () => {
      const c = document.querySelector<HTMLCanvasElement>(".viewer-content > canvas");
      if (!c || !c.hidden || !c.width) return false;
      if (c.getContext("2d")!.getImageData(10, 10, 1, 1).data[1] <= 190) return false;
      (window as any).loopHits.length = 0;
      return true;
    },
    undefined,
    { timeout: 8_000 },
  );
  await page.keyboard.press("Home");
  await expect
    .poll(() =>
      page
        .locator(".viewer-content video")
        .evaluate(
          (el: HTMLVideoElement) =>
            el.readyState >= 2 && !el.seeking && Math.abs(el.currentTime - 0.16) < 0.001,
        ),
    )
    .toBe(true);
  await expect(sheet).toBeHidden();
  expect(await returns()).toEqual([]);
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
});
