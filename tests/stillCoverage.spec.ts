import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { codeAt, marker } from "./stillFixtures";

test("尚未复制的 B 帧在创建解码器前报错，完整片头仍可按原片帧号出图", async ({ page }, info) => {
  const source = info.outputPath("source.mp4");
  marker(source);
  const file = info.outputPath("拷贝中断.mp4");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    source,
    "-c:v",
    "libx264",
    "-threads",
    "1",
    "-x264-params",
    "bframes=2:b-adapt=0:scenecut=0",
    "-movflags",
    "+faststart",
    file,
  ]);
  const positions = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "packet=pos,pts_time", "-of", "json", file],
    { encoding: "utf8" },
  );
  const packets: { pos: string; pts_time: string }[] = JSON.parse(positions).packets;
  // End the copy exactly after a reference frame, before at least one
  // picture that must be displayed earlier but has yet to be decoded.
  const kept = packets.findIndex(
    (p, i) => i > 25 && i + 1 < packets.length && Number(p.pts_time) > Number(packets[i + 1].pts_time),
  );
  expect(kept).toBeGreaterThan(25);
  const cutoff = Number(packets[kept + 1].pos);
  const edge = Math.min(...packets.slice(kept + 1).map((x) => Number(x.pts_time)));
  const raw = readFileSync(file).subarray(0, cutoff).toString("base64");
  await page.goto("/");
  const result = await page.evaluate(
    async ({ raw, edge }) => {
      const { renderStill } = await import("/src/lib/stillBrowser.ts");
      const source = new File([Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))], "拷贝中断.mp4", {
        type: "video/mp4",
      });
      const asset = {
        kind: "video",
        file_name: source.name,
        source_path: "blob:camera",
        width: 160,
        height: 90,
      };
      const picture = (sample: number) =>
        renderStill({ sample, asset, width: 160, height: 90 }, () => source);
      const head = await picture(12.5 / 25 - 1e-6);
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const image = await createImageBitmap(head);
      ctx.drawImage(image, 0, 0);
      image.close();
      const bars = Array.from({ length: 8 }, (_, i) => ctx.getImageData(i * 16 + 8, 40, 1, 1).data[0]);
      const create = URL.createObjectURL;
      let attempts = 0,
        error = "";
      URL.createObjectURL = () => {
        attempts++;
        throw Error("意外打开了损坏的镜头");
      };
      try {
        await picture(edge + 0.5 / 25 - 1e-6);
      } catch (e) {
        error = String(e);
      } finally {
        URL.createObjectURL = create;
      }
      return {
        attempts,
        error,
        type: head.type,
        bars,
        decoders: document.querySelectorAll("[data-frame-decoder]").length,
      };
    },
    { raw, edge },
  );
  expect(result.type).toBe("image/png");
  expect(codeAt((i) => result.bars[i])).toBe(12);
  expect(result.error).toContain("尚未复制完整");
  expect(result.attempts).toBe(0);
  expect(result.decoders).toBe(0);
});
