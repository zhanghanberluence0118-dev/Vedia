import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";

test.beforeEach(async ({ page }, info) => {
  // A genuine black opening, then magenta. The 20% poster target is 560 ms.
  const clip = info.outputPath("变色.mp4");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=black:s=160x90:r=10:d=2.8,drawbox=w=iw:h=ih:t=fill:color=0xff00ff:enable='gte(n,5)'",
    "-threads",
    "1",
    "-c:v",
    "libx264",
    "-g",
    "1",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    clip,
  ]);
  await page.route("**/frame-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<input type=file>",
    }),
  );
  await page.goto("/frame-test");
  await page.locator("input").setInputFiles(clip);
});

test("封面跳过旧帧，胶片保留真黑画面，没有 VideoFrame 仍可采样", async ({ page }) => {
  const results = await page.evaluate(async () => {
    const { probeBrowserAsset } = await import("/src/lib/browserMediaProbe.ts");
    const { registerBrowserBlob, getBrowserBlob, releaseBrowserBlobs } =
      await import("/src/lib/browserMedia.ts");
    const { localFilmstrip } = await import("/src/components/localFilmstrip.ts");
    const file = document.querySelector("input")!.files![0];
    const original = window.VideoFrame;
    async function color(blob: Blob) {
      const image = await createImageBitmap(blob);
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      image.close();
      const [r, g, b] = ctx.getImageData(58, 34, 1, 1).data;
      return r > 210 && g < 40 && b > 210 ? "magenta" : r + g + b < 30 ? "black" : "other";
    }
    const results = [];
    for (const mode of ["stale", "absent", "partial"]) {
      let made = 0;
      let closed = 0;
      Object.defineProperty(window, "VideoFrame", {
        configurable: true,
        value:
          mode === "absent"
            ? undefined
            : function (video: HTMLVideoElement) {
                if (mode === "stale" && made++ === 0)
                  return { timestamp: 0, duration: 100_000, close: () => closed++ };
                if (mode === "partial" || !original) throw new TypeError("Unsupported source");
                return new original(video);
              },
      });
      const pending: string[] = [];
      const signal = new AbortController().signal;
      const asset = await probeBrowserAsset(
        file,
        "video",
        (blob) => {
          const url = registerBrowserBlob(blob);
          pending.push(url);
          return url;
        },
        signal,
      );
      const strip = await localFilmstrip(asset.source_path, 0, 400_000, signal);
      const poster = await color(getBrowserBlob(asset.thumbnail_path!)!);
      results.push({ mode, poster, strip: await color(strip!), closed });
      releaseBrowserBlobs(pending);
    }
    return results;
  });
  expect(results).toEqual([
    { mode: "stale", poster: "magenta", strip: "black", closed: 1 },
    { mode: "absent", poster: "magenta", strip: "black", closed: 0 },
    { mode: "partial", poster: "magenta", strip: "black", closed: 0 },
  ]);
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
});

test("封面等待新帧时取消，已取帧、定时器、画布、解码器和对象地址都释放", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { importBrowserFiles, getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const { frameRetryMs } = await import("/src/lib/browserMediaFrame.ts");
    const file = document.querySelector("input")!.files![0];
    const controller = new AbortController();
    const urls: string[] = [];
    const create = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      urls.push(url);
      return url;
    };
    const canvases: HTMLCanvasElement[] = [];
    const videos: HTMLVideoElement[] = [];
    const element = document.createElement.bind(document);
    document.createElement = ((...args: Parameters<typeof element>) => {
      const node = element(...args);
      if (node instanceof HTMLCanvasElement) canvases.push(node);
      if (node instanceof HTMLVideoElement) videos.push(node);
      return node;
    }) as typeof element;
    let entered!: () => void;
    const sampling = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let made = 0;
    let closed = 0;
    Object.defineProperty(window, "VideoFrame", {
      configurable: true,
      value: function () {
        made++;
        entered();
        return { timestamp: 0, duration: 10_000, close: () => closed++ };
      },
    });
    const job = importBrowserFiles([file], { signal: controller.signal });
    await sampling;
    controller.abort();
    const batch = await job;
    await new Promise((done) => setTimeout(done, frameRetryMs.reduce((sum, n) => sum + n, 0) + 20));
    return {
      count: batch.length,
      made,
      closed,
      canvases: canvases.map((c) => [c.width, c.height]),
      videos: videos.map((v) => [v.isConnected, v.hasAttribute("src"), v.paused, v.readyState]),
      retained: urls.map((u) => !!getBrowserBlob(u)),
    };
  });
  expect(result).toEqual({
    count: 0,
    made: 1,
    closed: 1,
    canvases: [[0, 0]],
    videos: [[false, false, true, 0]],
    retained: [false],
  });
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
});
