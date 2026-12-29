import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";

const bars = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0],
  [0, 255, 255],
  [255, 0, 255],
  [255, 255, 255],
  [128, 128, 128],
];

test.beforeEach(async ({ page }, info) => {
  // Eight half-second bars, with black lead-in and tail outside the trim.
  const clip = info.outputPath("取样.mp4");
  const filter = ["color=black:s=90x160:r=20:d=5"];
  for (const [i, color] of bars.entries()) {
    const hex = color.map((c) => c.toString(16).padStart(2, "0")).join("");
    filter.push(
      "drawbox=w=iw:h=ih:t=fill:color=0x" +
        hex +
        ":enable='between(n," +
        (10 + i * 10) +
        "," +
        (19 + i * 10) +
        ")'",
    );
  }
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    filter.join(","),
    "-threads",
    "1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    clip,
  ]);
  await page.route("**/filmstrip-test", (route) =>
    route.fulfill({ contentType: "text/html", body: "<input type=file><button>Sample</button>" }),
  );
  await page.goto("/filmstrip-test");
  await page.locator("input").setInputFiles(clip);
  await page.locator("button").focus();
});

test("本地胶片八个格子均取到入出点之间的真实像素，竖屏左右留黑", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { localFilmstrip } = await import("/src/components/localFilmstrip.ts");
    const source = URL.createObjectURL(document.querySelector("input")!.files![0]);
    const sample = await localFilmstrip(source, 500_000, 4_500_000, new AbortController().signal);
    URL.revokeObjectURL(source);
    if (!sample) throw new Error("No filmstrip returned");
    const image = new Image();
    image.src = URL.createObjectURL(sample);
    await image.decode();
    URL.revokeObjectURL(image.src);
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    const pixels = (x: number) =>
      Array.from({ length: 8 }, (_, i) =>
        Array.from(ctx.getImageData(i * 128 + x, 36, 1, 1).data.slice(0, 3)),
      );
    return {
      size: [canvas.width, canvas.height],
      center: pixels(64),
      left: pixels(8),
      right: pixels(120),
    };
  });
  expect(result.size).toEqual([1024, 72]);
  for (const [i, expected] of bars.entries()) {
    for (const [channel, value] of expected.entries())
      expect(Math.abs(value - result.center[i][channel]), JSON.stringify(result.center)).toBeLessThan(
        20,
      );
  }
  expect(Math.max(...result.left.flat(), ...result.right.flat())).toBeLessThan(8);
  await expect(page.locator("button")).toBeFocused();
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
});

test("纯黑素材能取样，空画布、取消和损坏的素材不会留下播放器", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { localFilmstrip } = await import("/src/components/localFilmstrip.ts");
    const source = URL.createObjectURL(document.querySelector("input")!.files![0]);
    const broken = URL.createObjectURL(new Blob(["broken"], { type: "video/mp4" }));
    const signal = new AbortController().signal;
    const controller = new AbortController();
    const pending = localFilmstrip(source, 0, 400_000, controller.signal);
    const invisible =
      !!document.querySelector("[data-frame-decoder][aria-hidden=true]") &&
      !document.querySelector("video");
    controller.abort();
    const aborted = await pending;
    const invalid = await localFilmstrip(broken, 0, 400_000, signal);
    const black = await localFilmstrip(source, 0, 400_000, signal);
    const original = CanvasRenderingContext2D.prototype.drawImage;
    try {
      // Simulate a browser that completes seeks without presenting frames.
      CanvasRenderingContext2D.prototype.drawImage = () => {};
      const blank = await localFilmstrip(source, 0, 400_000, signal);
      return { invisible, aborted, invalid, blank, black: !!black?.size };
    } finally {
      CanvasRenderingContext2D.prototype.drawImage = original;
      URL.revokeObjectURL(source);
      URL.revokeObjectURL(broken);
    }
  });
  expect(result).toEqual({ invisible: true, aborted: null, invalid: null, blank: null, black: true });
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
  await expect(page.locator("button")).toBeFocused();
});

test("单格未就绪时只重试这一格，缺少 VideoFrame 时仍可取样", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { localFilmstrip } = await import("/src/components/localFilmstrip.ts");
    const source = URL.createObjectURL(document.querySelector("input")!.files![0]);
    const signal = new AbortController().signal;
    const native = CanvasRenderingContext2D.prototype.drawImage;
    const descriptor = Object.getOwnPropertyDescriptor(window, "VideoFrame");
    const attempts = Array(8).fill(0);
    try {
      CanvasRenderingContext2D.prototype.drawImage = function (...args) {
        if (this.canvas.width === 1024) {
          const cell = Math.floor(args[1] / 128);
          attempts[cell]++;
          if (cell === 6 && attempts[cell] === 1) return;
        }
        native.apply(this, args);
      };
      const sheet = await localFilmstrip(source, 500_000, 4_500_000, signal);
      CanvasRenderingContext2D.prototype.drawImage = native;
      if (!sheet) throw new Error("未能生成胶片");
      const image = new Image();
      image.src = URL.createObjectURL(sheet);
      await image.decode();
      URL.revokeObjectURL(image.src);
      const canvas = document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 72;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const cell = ctx.getImageData(6 * 128 + 64, 36, 1, 1).data;
      if (descriptor)
        Object.defineProperty(window, "VideoFrame", { configurable: true, value: undefined });
      const fallback = await localFilmstrip(source, 500_000, 4_500_000, signal);
      return { attempts, white: Math.min(...cell), fallback: !!fallback?.size };
    } finally {
      CanvasRenderingContext2D.prototype.drawImage = native;
      if (descriptor) Object.defineProperty(window, "VideoFrame", descriptor);
      URL.revokeObjectURL(source);
    }
  });
  expect(result.attempts).toEqual([1, 1, 1, 1, 1, 1, 2, 1]);
  expect(result.white).toBeGreaterThan(234);
  expect(result.fallback).toBe(true);
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
});
