import { expect, test, type Locator, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=last-train");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    const takes = p.episodes[0].scenes[0].shots[0].picture_takes;
    takes[0].trim_in_us = 480000;
    takes[1].trim_in_us = 800000;
    takes[2].trim_in_us = 1200000;
    store.getState().loadProject(p, null);
  });
});

function landed(videos: Locator, ...seconds: number[]) {
  return videos.evaluateAll(
    (els: HTMLVideoElement[], targets: number[]) =>
      els.length === targets.length &&
      els.every(
        (el, i) =>
          el.paused &&
          !el.seeking &&
          el.readyState >= 2 &&
          Math.abs(el.currentTime - targets[i]) < 0.002,
      ),
    seconds,
  );
}

async function compare(page: Page) {
  await page.getByTitle("与当前版本对照 近景 · 等候").click();
  const dialog = page.getByRole("dialog", { name: "版本对照" });
  const videos = dialog.locator("video");
  await expect.poll(() => landed(videos, 0.48, 0.8)).toBe(true);
  return { dialog, videos };
}

// Use actual decoders. Add the next key as soon as the first seek begins,
// before the browser thread can deliver its asynchronous seeked event.
async function step(videos: Locator, follow?: "BracketRight" | "Space") {
  await videos.evaluateAll((els: HTMLVideoElement[], follow) => {
    const original = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
    function key(code: string, shiftKey = false) {
      els[0].dispatchEvent(
        new KeyboardEvent("keydown", { code, key: code, shiftKey, bubbles: true, cancelable: true }),
      );
    }
    const log: { time: number; overlap: boolean }[][] = els.map(() => []);
    Object.assign(window, { sourceSeeks: log });
    els.forEach((el, i) =>
      Object.defineProperty(el, "currentTime", {
        ...original,
        set(time: number) {
          log[i].push({ time, overlap: el.seeking });
          original.set!.call(el, time);
          if (!i && log[i].length === 1)
            queueMicrotask(() => {
              key("ArrowRight", true);
              if (follow) queueMicrotask(() => key(follow));
            });
        },
      }),
    );
    key("ArrowRight");
  }, follow);
}
const requests = (page: Page) => page.evaluate(() => (window as any).sourceSeeks);

test("版本对照连按一步、十步，两个解码器最终都对准第 11 帧", async ({ page }) => {
  const { dialog, videos } = await compare(page);
  await step(videos);
  await expect(dialog.getByLabel("对照帧")).toHaveValue("11");
  await expect.poll(() => landed(videos, 0.92, 1.24)).toBe(true);
  expect(await requests(page)).toEqual([
    [
      { time: 0.52, overlap: false },
      { time: 0.92, overlap: false },
    ],
    [
      { time: 0.84, overlap: false },
      { time: 1.24, overlap: false },
    ],
  ]);
});

test("对照定位中换候选，旧片段的延迟定位不会覆盖新入点", async ({ page }) => {
  const { dialog, videos } = await compare(page);
  await step(videos, "BracketRight");
  await expect(dialog.getByLabel("候选版本")).toHaveValue("v3");
  await expect.poll(() => landed(videos, 0.92, 1.64)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("源片连续定位后立即播放仍从最后一次请求开始", async ({ page }) => {
  await page.getByLabel("打开 近景 · 等候 源监视器").click();
  const dialog = page.getByRole("dialog", { name: "源监视器" });
  const video = dialog.locator("video");
  await expect.poll(() => landed(video, 0.8)).toBe(true);
  await step(video, "Space");
  await expect(dialog.getByLabel("暂停源片")).toBeVisible();
  await expect
    .poll(() => requests(page))
    .toEqual([
      [
        { time: 0.84, overlap: false },
        { time: 1.24, overlap: false },
      ],
    ]);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 1.24))
    .toBe(true);
});
