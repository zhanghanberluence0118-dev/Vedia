import { expect, test } from "@playwright/test";
import { openEpisode } from "./episode";

test("本地视频按需生成胶片，重复素材共用压缩缓存，关闭释放显示地址", async ({ page }) => {
  await openEpisode(page);
  const film = page.getByRole("button", { name: "胶片模式" });
  const strips = page.locator("[data-filmstrip]");
  const before = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const probe = { sheets: 0, released: [] as string[] };
    Object.assign(window, { probe });
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      if (this.width === 1024 && this.height === 72) probe.sheets++;
      return encode.apply(this, args);
    };
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url: string) => {
      probe.released.push(url);
      revoke(url);
    };
    return useWorkbenchStore.getState().undoStack.length;
  });
  await expect(film).toHaveAttribute("aria-pressed", "false");
  await expect(strips).toHaveCount(0);
  await film.click();
  await expect(strips).toHaveCount(3, { timeout: 10000 });
  await expect(page.locator("video")).toHaveCount(1);
  await expect(film).toBeFocused();
  const url = await strips
    .first()
    .locator("[data-sample]")
    .first()
    .evaluate((cell) => getComputedStyle(cell).backgroundImage.split('"')[1]);
  expect(url.startsWith("blob:")).toBe(true);
  const urls = () =>
    strips.evaluateAll((items) =>
      items.map(
        (el) => getComputedStyle(el.querySelector("[data-sample]")!).backgroundImage.split('"')[1],
      ),
    );
  expect(await urls()).toEqual([url, url, url]);
  await film.click();
  await expect(strips).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((url) => (window as any).probe.released.includes(url), url))
    .toBe(true);
  await film.click();
  await expect(strips).toHaveCount(3);
  const [next] = await urls();
  expect(next).not.toBe(url);
  expect(await urls()).toEqual([next, next, next]);
  const after = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    return [(window as any).probe.sheets, useWorkbenchStore.getState().undoStack.length];
  });
  expect(after).toEqual([1, before]);

  // Removing just one visible reference must not invalidate the others.
  await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    state.deleteShots([assembleEpisode(state.project)[0].shot_id]);
  });
  await expect(strips).toHaveCount(2);
  expect(await urls()).toEqual([next, next]);
  const releases = () =>
    page.evaluate((id) => (window as any).probe.released.filter((u: string) => u === id).length, next);
  expect(await releases()).toBe(0);
  await film.click();
  await expect.poll(releases).toBe(1);
});

test("浏览器解码可在首帧之前取消，不读取文件路径或远程地址", async ({ page }) => {
  await openEpisode(page);
  const result = await page.evaluate(async () => {
    const { localFilmstrip } = await import("/src/components/localFilmstrip.ts");
    const source = document.querySelector("video")!.src;
    const controller = new AbortController();
    const task = localFilmstrip(source, 0, 3e6, controller.signal);
    controller.abort();
    const signal = new AbortController().signal;
    return [
      await task,
      await localFilmstrip("file:///private/video.mp4", 0, 3e6, signal),
      await localFilmstrip("https://example.invalid/video.mp4", 0, 3e6, signal),
    ];
  });
  expect(result).toEqual([null, null, null]);
  await expect(page.locator("video")).toHaveCount(1);
});

test("播放中请求胶片会延后采样，暂停后无需再次开启", async ({ page }) => {
  await openEpisode(page);
  const time = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      const s = useWorkbenchStore.getState();
      return s.isPlaying ? s.playheadUs : 0;
    });
  await page.keyboard.press("Space");
  await expect.poll(time).toBeGreaterThan(0);
  await page.getByRole("button", { name: "胶片模式" }).click();
  const start = await time();
  await expect.poll(time).toBeGreaterThan(start + 450000);
  await expect(page.locator("[data-filmstrip]")).toHaveCount(0);
  await page.keyboard.press("k");
  await expect(page.locator("[data-filmstrip]")).toHaveCount(3, { timeout: 10000 });
});
