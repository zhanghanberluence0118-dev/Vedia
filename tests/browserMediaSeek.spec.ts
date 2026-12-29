import { test, expect, type Locator } from "@playwright/test";
import { execFileSync } from "node:child_process";

// Hold the old element across unmount so this test cannot pass just because
// the browser happened to run its garbage collector.
async function checkRetired(video: Locator) {
  const held = await video.evaluateHandle((el) => el as HTMLVideoElement);
  return async () => {
    try {
      await expect
        .poll(() =>
          held.evaluate(
            (el) => !el.isConnected && !el.hasAttribute("src") && !el.readyState && el.paused,
          ),
        )
        .toBe(true);
    } finally {
      await held.dispose();
    }
  };
}

async function rendered(video: Locator, target?: number) {
  await expect(video).toHaveAttribute("preload", "metadata");
  await expect
    .poll(() =>
      video.evaluate((node: HTMLVideoElement, time) => {
        if (node.error) return node.error.code;
        if (node.seeking || node.readyState < 2) return false;
        if (time != null && Math.abs(node.currentTime - time) > 0.02) return false;
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 18;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(node, 0, 0, 32, 18);
        return ctx.getImageData(0, 0, 32, 18).data.some((v, i) => i % 4 !== 3 && v > 120);
      }, target),
    )
    .toBe(true);
}

test("大文件本地视频能显示首帧、连续定位、播放、掠览和拖边，关闭后释放", async ({ page }) => {
  test.setTimeout(60000);
  // This creates a real ~6.4 MiB MP4. On WebKit an eager blob download can
  // fail before loadedmetadata or only after the first successful seek.
  const file = test.info().outputPath("large.mp4");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=1280x720:r=24:d=5",
    "-c:v",
    "libx264",
    "-threads",
    "2",
    "-g",
    "24",
    "-preset",
    "ultrafast",
    "-crf",
    "12",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    file,
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const [choose] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "导入画面", exact: true }).click(),
  ]);
  await choose.setFiles(file);
  const main = page.locator(".viewer-canvas video");
  await expect(main).toBeVisible({ timeout: 15000 });
  await rendered(main, 0);
  const urls = await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const [asset] = store.getState().project.assets;
    return [asset.source_path, asset.thumbnail_path!];
  });
  expect(urls.every((u) => u.startsWith("blob:"))).toBe(true);
  for (const time of [0.2, 0.24, 4.6, 0.16]) {
    await page.evaluate(async (seconds) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      store.getState().setPlayheadUs(seconds * 1e6);
    }, time);
    await rendered(main, time);
  }
  const play = (active: boolean) =>
    page.evaluate(async (active) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      store.getState().setIsPlaying(active);
    }, active);
  await play(true);
  await expect
    .poll(() => main.evaluate((el: HTMLVideoElement) => !el.paused && el.currentTime > 0.28))
    .toBe(true);
  await play(false);
  await expect(main).toHaveJSProperty("paused", true);
  await rendered(main);

  const card = page.locator("[data-source-skim]").first();
  for (const x of [14, 50]) {
    const before = await card.getAttribute("data-time");
    await card.hover({ position: { x, y: 18 } });
    await expect
      .poll(async () => {
        const time = await card.getAttribute("data-time");
        return !!time && time !== before;
      })
      .toBe(true);
  }
  await page.mouse.move(0, 0);
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
  await page.locator(".take-choice").first().press("Space");
  const source = page.locator(".source-stage video");
  await rendered(source);
  const sourceRetired = await checkRetired(source);
  for (const time of [0.1, 4.65, 1.45]) {
    await source.evaluate((el: HTMLVideoElement, t) => {
      el.currentTime = t;
    }, time);
    await rendered(source, time);
  }
  await page.keyboard.press("Escape");
  await expect(source).toHaveCount(0);
  await sourceRetired();

  const edge = page.getByTitle("拖动裁剪结尾").first();
  const box = (await edge.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  const boundary = page.locator(".vtl-edge-frame");
  await page.mouse.move(x - 50, y);
  await rendered(boundary);
  const edgeRetired = await checkRetired(boundary);
  const first = await boundary.evaluate((el: HTMLVideoElement) => el.currentTime);
  await page.mouse.move(x - 100, y);
  await expect
    .poll(() => boundary.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeLessThan(first);
  await rendered(boundary);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(boundary).toHaveCount(0);
  await edgeRetired();

  const mainRetired = await checkRetired(main);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().loadProject(blankProject(), null);
  });
  await expect(page.locator("video, [data-frame-decoder]")).toHaveCount(0);
  await mainRetired();
  await expect
    .poll(() =>
      page.evaluate(async (urls) => {
        const { getBrowserBlob } = await import("/src/lib/browserMedia.ts");
        return urls.some((url) => !!getBrowserBlob(url));
      }, urls),
    )
    .toBe(false);
});

test("切到后台、原位重连和撤销重挂不会误清正在使用的视频", async ({ page }) => {
  await page.goto("/");
  const [choose] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "导入画面", exact: true }).click(),
  ]);
  await choose.setFiles("public/samples/last-train/media/1.mp4");
  const video = page.locator(".viewer-canvas video");
  const ready = async (url: string) => {
    await expect
      .poll(() =>
        video.evaluate((el: HTMLVideoElement) => el.readyState >= 2 && !el.error && el.currentSrc),
      )
      .toBe(url);
  };
  await expect(video).toBeVisible({ timeout: 15000 });
  const original = (await video.getAttribute("src"))!;
  await ready(original);
  const other = await page.context().newPage();
  await other.bringToFront();
  await page.bringToFront();
  await other.close();
  await ready(original);
  const next = await page.evaluate(async () => {
    const { getBrowserBlob, registerBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const state = store.getState();
    const [asset] = state.project.assets;
    const path = registerBrowserBlob(getBrowserBlob(asset.source_path)!);
    state.relinkAsset(asset.id, { ...asset, source_path: path });
    return path;
  });
  await ready(next);
  const edit = (method: "undo" | "redo") =>
    page.evaluate(async (method) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      store.getState()[method]();
    }, method);
  await edit("undo");
  await ready(original);
  const retired = await checkRetired(video);
  await edit("undo");
  await retired();
  await edit("redo");
  await ready(original);
  await edit("redo");
  await ready(next);
});
