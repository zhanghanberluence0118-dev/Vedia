import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("导入海报、胶片、切镜预读和 PNG 均保留相机旋转、像素比例与四角颜色", async ({ page }, info) => {
  test.setTimeout(45_000);
  const ffmpeg = (...args: string[]) =>
    execFileSync("ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-threads",
      "1",
      "-filter_threads",
      "1",
      ...args,
    ]);
  const master = info.outputPath("quarters.mp4");
  ffmpeg(
    "-f",
    "lavfi",
    "-i",
    "color=red:s=160x90:r=25:d=1,drawbox=x=80:y=0:w=80:h=45:t=fill:c=lime,drawbox=x=0:y=45:w=80:h=45:t=fill:c=blue,drawbox=x=80:y=45:w=80:h=45:t=fill:c=yellow",
    "-c:v",
    "libx264",
    "-threads",
    "1",
    master,
  );
  await page.goto("/");
  const cases = [
    { name: "left", rotation: "90", width: 90, height: 160, colors: "GYRB" },
    { name: "right", rotation: "-90", width: 90, height: 160, colors: "BRYG" },
    { name: "inverted", rotation: "180", width: 160, height: 90, colors: "YBGR" },
    { name: "wide", rotation: "0", width: 213, height: 90, colors: "RGBY" },
  ];
  const results = [];
  for (const c of cases) {
    const path = info.outputPath(c.name + ".mp4");
    ffmpeg(
      "-display_rotation",
      c.rotation,
      "-i",
      master,
      "-c:v",
      "copy",
      ...(c.name === "wide"
        ? ["-bsf:v", "h264_metadata=sample_aspect_ratio=4/3", "-aspect", "64:27"]
        : []),
      path,
    );
    const raw = readFileSync(path).toString("base64");
    const seen = await page.evaluate(
      async ({ raw, caseInfo }) => {
        const { registerBrowserBlob, getBrowserBlob, releaseBrowserBlobs } =
          await import("/src/lib/browserMedia.ts");
        const { probeBrowserAsset } = await import("/src/lib/browserMediaProbe.ts");
        const { drawDecodedFrame } = await import("/src/lib/browserMediaFrame.ts");
        const { localFilmstrip } = await import("/src/components/localFilmstrip.ts");
        const { RenderJob } = await import("/src/lib/browserRenderJob.ts");
        const { withMedia } = await import("/src/lib/browserRenderMedia.ts");
        const { renderStill } = await import("/src/lib/stillBrowser.ts");
        const file = new File([Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))], "相机.mp4", {
          type: "video/mp4",
        });
        const signal = new AbortController().signal;
        const urls: string[] = [];
        const register = (blob: Blob) => {
          const url = registerBrowserBlob(blob);
          urls.push(url);
          return url;
        };
        const { width, height } = caseInfo;
        function quadrant(ctx: CanvasRenderingContext2D, box = ctx.canvas.width) {
          const h = ctx.canvas.height;
          const scale = Math.min(box / width, h / height);
          const w = width * scale,
            inner = height * scale;
          const color = (x: number, y: number) => {
            const [r, g, b, a] = ctx.getImageData(x, y, 1, 1).data;
            if (!a) return "_";
            if (r > 180 && g > 180 && b < 60) return "Y";
            if (r > 180 && g < 60 && b < 60) return "R";
            if (g > 180 && r < 60 && b < 60) return "G";
            if (b > 180 && r < 60 && g < 60) return "B";
            return r + g + b < 80 ? "_" : "?";
          };
          const corners = [];
          for (const y of [-1, 1])
            for (const x of [-1, 1])
              corners.push(color(box / 2 + (x * w) / 4, h / 2 + (y * inner) / 4));
          if (box - w > 10) corners.push(color((box - w) / 2 - 4, h / 2));
          if (h - inner > 10) corners.push(color(box / 2, (h - inner) / 2 - 4));
          return corners.join("");
        }
        async function read(blob: Blob, cell?: number) {
          const image = await createImageBitmap(blob);
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
          ctx.drawImage(image, 0, 0);
          image.close();
          return quadrant(ctx, cell);
        }
        const job = new RenderJob({ signal });
        try {
          const a = await probeBrowserAsset(file, "video", register, signal);
          const poster = await read(getBrowserBlob(a.thumbnail_path)!);
          const strip = await read((await localFilmstrip(a.source_path, 0, 900_000, signal))!, 128);
          const png = await read(
            await renderStill(
              { asset: a, width: 320, height: 320, sample: 0.5 },
              getBrowserBlob,
              signal,
            ),
          );
          await job.preparePicture(a, getBrowserBlob);
          const cut = await withMedia(a, job, async (video: HTMLVideoElement) => {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
            for (let i = 0; i < 40; i++) {
              if (drawDecodedFrame(video, ctx, 0, { requireFresh: true })) return quadrant(ctx);
              await new Promise((done) => setTimeout(done, 25));
            }
            return "missing";
          });
          return { name: caseInfo.name, poster, strip, png, cut };
        } finally {
          job.release();
          releaseBrowserBlobs(urls);
        }
      },
      { raw, caseInfo: c },
    );
    results.push(seen);
  }
  expect(results).toEqual(
    cases.map(({ name, colors }) => ({
      name,
      poster: colors,
      strip: colors + (name === "inverted" ? "" : "_"),
      png: colors + "_",
      cut: colors,
    })),
  );
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
});
