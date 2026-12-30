import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { cameraClock, soundOrigin } from "../src/lib/browserRenderSoundTime";

function movie(extension: string, codec: string, delay: number, rate = 48000, videoDelay = 0) {
  const dir = mkdtempSync(join(tmpdir(), "vedia-sound-"));
  const name = "camera." + extension;
  const path = join(dir, name);
  try {
    execFileSync("ffmpeg", [
      "-v",
      "error",
      ...(videoDelay ? ["-itsoffset", String(videoDelay)] : []),
      "-f",
      "lavfi",
      "-i",
      "color=black:size=160x90:r=25:d=1.4",
      "-itsoffset",
      String(delay),
      "-f",
      "lavfi",
      "-i",
      "aevalsrc=0.45*sin(2*PI*1150*t):s=" + rate + ":d=0.8",
      ...(videoDelay ? ["-fps_mode", "passthrough"] : []),
      "-c:v",
      extension === "webm" ? "libvpx" : "libx264",
      "-threads",
      "1",
      "-c:a",
      codec,
      path,
    ]);
    // Use the container timestamps, independent of the JS parser, to place
    // the test pulse on the 48 kHz movie clock.
    const bytes = execFileSync("ffmpeg", [
      "-v",
      "error",
      // If both tracks are delayed, measure on the movie clock.
      ...(videoDelay ? [] : ["-copyts"]),
      "-i",
      path,
      "-map",
      "0:a:0",
      "-vn",
      "-af",
      "aresample=48000:async=1:first_pts=0",
      "-ac",
      "1",
      "-f",
      "f32le",
      "pipe:1",
    ]);
    const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const lead = pcm.findIndex((v) => Math.abs(v) > 0.09);
    let tail = pcm.length - 1;
    while (tail >= 0 && Math.abs(pcm[tail]) <= 0.09) tail--;
    return { lead, tail, name, codec, delay, videoDelay, data: readFileSync(path).toString("base64") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("不重复补入解码器已有的静音或 Opus 预滚，截断头部交给原来的解码流程", () => {
  const time = { start: 16032, span: 67200, priming: 312 };
  expect(soundOrigin(time, 67200)).toBe(16032);
  expect(soundOrigin(time, 67512)).toBe(15720);
  expect(soundOrigin(time, 83232)).toBe(0);
  expect(soundOrigin({ start: 0, span: 67200 }, 67200)).toBe(0);
  const camera = { start: 18000, span: 38400, movieStart: 15360 };
  expect(soundOrigin(camera, 38400)).toBe(18000);
  expect(soundOrigin(camera, 56400)).toBe(0);
  expect(soundOrigin(camera, 71760)).toBe(-15360);
  for (const bytes of [
    [],
    [0, 0, 0, 24, 109, 111, 111, 118],
    [0x1a, 0x45, 0xdf, 0xa3, 0x80],
    [0, 0, 0, 1, 109, 111, 111, 118, 255, 255, 255, 255, 255, 255, 255, 255],
  ])
    expect(cameraClock(Uint8Array.from(bytes).buffer)).toBeUndefined();
});

test("相机起声与文件时间一致，选段不重启音频，叠加轨可填补同期声前后空隙", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("工程名称").waitFor();
  const cases = [
    movie("mov", "pcm_s16le", 0.333),
    movie("mp4", "aac", 0.04),
    movie("mp4", "aac", -0.125),
    movie("mp4", "aac", 0.333, 44100),
    movie("mov", "pcm_s16le", 0.68, 48000, 0.32),
    movie("mov", "pcm_s16le", 0.32, 48000, 0.72),
    movie("mp4", "aac", 0.68, 48000, 0.32),
    movie("mp4", "aac", 0.333, 44100, 0.32),
    movie("webm", "libopus", 0.333),
    movie("webm", "libvorbis", 0.04),
  ];
  for (const { name, data, lead, tail, codec, delay, videoDelay } of cases) {
    const info = [codec, videoDelay, delay].join(" ");
    const result = await page.evaluate(
      async ({ name, data }) => {
        const { RenderJob } = await import("/src/lib/browserRenderJob.ts");
        const { mix } = await import("/src/lib/browserRenderAudio.ts");
        const { cameraClock } = await import("/src/lib/browserRenderSoundTime.ts");
        const raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const dataBytes = raw.slice();
        const clock = cameraClock(raw.buffer);
        const file = new File([raw], name);
        const asset = {
          kind: "video",
          source_path: "camera",
          file_name: name,
          duration_us: 1_400_000,
          has_audio: true,
        };
        const n = 67200;
        const clip = {
          asset,
          start: 0,
          from: 0,
          samples: n,
          volume: 1,
          elapsed: 0,
          total: n,
          head: 0,
          tail: 0,
        };
        const timeline = { pictures: [], samples: n, sounds: [clip] };
        const job = new RenderJob({});
        try {
          await job.prepare(timeline, () => file);
          const { left: p } = await mix(timeline, job);
          const start = p.findIndex((v) => Math.abs(v) > 0.09 * Math.SQRT1_2);
          let last = p.length - 1;
          while (last >= 0 && Math.abs(p[last]) <= 0.09 * Math.SQRT1_2) last--;
          const off = 6016;
          const { left: q } = await mix(
            { pictures: [], samples: n - off, sounds: [{ ...clip, from: off, samples: n - off }] },
            job,
          );
          const error = q.reduce((d, v, i) => Math.max(d, Math.abs(v - p[i + off])), 0);
          // Offset two independent uses of the same media so that the second
          // has to keep the first audible inside its leading and trailing gaps.
          const shift = 22080;
          const { right: r } = await mix(
            { pictures: [], samples: n + shift, sounds: [clip, { ...clip, start: shift }] },
            job,
          );
          const overlap = r.reduce(
            (m, v, i) => Math.max(m, Math.abs(v - (p[i] ?? 0) - (p[i - shift] ?? 0))),
            0,
          );
          return { clock, start, last, error, overlap, clean: raw.every((b, i) => b === dataBytes[i]) };
        } finally {
          job.release();
        }
      },
      { name, data },
    );
    expect(result.clock, info).toBeDefined();
    expect(result.clean).toBe(true);
    expect(Math.abs(result.start - lead), info).toBeLessThanOrEqual(48);
    expect(Math.abs(result.last - tail), info).toBeLessThanOrEqual(48);
    expect(result.error, info).toBeLessThan(0.000002);
    expect(result.overlap, info).toBeLessThan(0.000002);
  }
});
