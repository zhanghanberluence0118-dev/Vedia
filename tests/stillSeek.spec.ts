import { expect, test } from "@playwright/test";
import { matchesRelativePts } from "../src/lib/browserRenderMedia";
import { marker, reference } from "./stillFixtures";

test("仅凭无时长、已知起点且与目标时刻精确吻合的画面确认跳转", () => {
  const target = 1.561;
  const origin = 920_000;
  const frame = { timestamp: 2_481_000, duration: null };
  expect(matchesRelativePts(frame, origin, target)).toBe(true);
  for (const delta of [-201, 201, 40_000])
    expect(matchesRelativePts({ ...frame, timestamp: frame.timestamp + delta }, origin, target)).toBe(
      false,
    );
  expect(matchesRelativePts(frame, undefined, target)).toBe(false);
  expect(matchesRelativePts({ ...frame, duration: 40_000 }, origin, target)).toBe(false);
  expect(matchesRelativePts({ ...frame, timestamp: origin }, origin, target)).toBe(false);
});

test("稀疏素材按实际画面时间取帧，即使 WebKit 报告的播放时钟仍停在零", async ({
  page,
  browserName,
}, info) => {
  await page.goto("/");
  const path = info.outputPath("reordered.mp4");
  const bytes = marker(path, "25", true);
  const code = await page.evaluate(
    async ({ bytes, stale }) => {
      const { renderStill } = await import("/src/lib/stillBrowser.ts");
      const file = new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], "reordered.mp4", {
        type: "video/mp4",
      });
      const asset = {
        kind: "video",
        file_name: file.name,
        source_path: "blob:fixture",
        width: 160,
        height: 90,
      };
      const frame = { width: 160, height: 90, sample: 39.5 / 25 - 1e-6, asset };
      // Simulate only the stale HTML clock. Decode the actual B-frames,
      // use their native timestamps and check the exported pixel content.
      const proto = HTMLMediaElement.prototype;
      const clock = Object.getOwnPropertyDescriptor(proto, "currentTime")!;
      if (stale) Object.defineProperty(proto, "currentTime", { ...clock, get: () => 0 });
      let png: Blob;
      try {
        png = await renderStill(frame, () => file);
      } finally {
        if (stale) Object.defineProperty(proto, "currentTime", clock);
      }
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 90;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const image = new Image();
      image.src = URL.createObjectURL(png);
      try {
        await image.decode();
        ctx.drawImage(image, 0, 0);
      } finally {
        URL.revokeObjectURL(image.src);
      }
      let code = 0;
      for (let i = 0; i < 8; i++)
        if (ctx.getImageData(i * 16 + 8, 40, 1, 1).data[0] > 128) code |= 1 << i;
      return code;
    },
    { bytes, stale: browserName === "webkit" },
  );
  expect(code).toBe(reference(path)[39]);
});
