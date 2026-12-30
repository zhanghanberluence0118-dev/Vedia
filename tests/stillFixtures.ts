import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, type Download } from "@playwright/test";

function media(args: string[], input?: Buffer) {
  return execFileSync("ffmpeg", ["-v", "error", "-threads", "1", "-filter_threads", "1", ...args], {
    input,
    maxBuffer: 32 * 1024 * 1024,
  });
}

// Coded frame number in eight vertical bars. Decode only their centres
// so the checks tolerate different chroma and resampling implementations.
export function marker(path: string, rate = "25", sparse = false) {
  const [n, d = 1] = rate.split("/").map(Number);
  const count = Math.ceil((2 * n) / d);
  const input = Buffer.alloc(160 * 90 * 3 * count);
  for (let i = 0; i < count; i++) {
    const row = Buffer.alloc(160 * 3, 180);
    for (let j = 0; j < 8; j++) row.fill(i & (1 << j) ? 255 : 0, j * 48, j * 48 + 48);
    input.fill(row, i * 160 * 90 * 3, (i + 1) * 160 * 90 * 3);
  }
  media(
    [
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-s",
      "160x90",
      "-framerate",
      rate,
      "-i",
      "pipe:0",
      ...(sparse
        ? ["-vf", "select='eq(n,0)+eq(n,2)+eq(n,23)+eq(n,39)+eq(n,48)+eq(n,49)'", "-fps_mode", "vfr"]
        : []),
      "-c:v",
      "libx264",
      "-threads",
      "1",
      "-g",
      "25",
      "-bf",
      "2",
      "-crf",
      "14",
      "-pix_fmt",
      "yuv420p",
      "-y",
      path,
    ],
    input,
  );
  return readFileSync(path).toString("base64");
}

export function offset(input: string, path: string, delay: "audio" | "video") {
  media([
    "-itsoffset",
    delay === "video" ? "0.333333" : "0",
    "-i",
    input,
    "-itsoffset",
    delay === "audio" ? "0.333333" : "0",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=2",
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-y",
    path,
  ]);
  return readFileSync(path).toString("base64");
}

export function reference(path: string, seconds = 2) {
  const frames = Math.round(seconds * 25);
  const video = media([
    "-i",
    path,
    "-map",
    "0:V:0",
    "-vf",
    "trim=end=" +
      seconds +
      ":end_frame=1,fps=25:start_time=0:eof_action=pass,tpad=stop_mode=clone:stop=-1,trim=start_frame=0:end_frame=" +
      frames,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-threads",
    "1",
    "pipe:1",
  ]);
  return Array.from({ length: frames }, (_, i) =>
    codeAt((j) => video[(i * 160 * 90 + 40 * 160 + j * 16 + 8) * 3]),
  );
}

export function codeAt(pixel: (bar: number) => number) {
  return Array.from({ length: 8 }, (_, i) => (pixel(i) > 128 ? 1 << i : 0)).reduce((a, b) => a + b, 0);
}

export async function readStill(download: Download, w: number, h: number) {
  const file = readFileSync(await download.path());
  expect(file.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect([file.readUInt32BE(16), file.readUInt32BE(20)]).toEqual([w, h]);
  const rgb = media(
    [
      "-f",
      "png_pipe",
      "-i",
      "pipe:0",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-threads",
      "1",
      "pipe:1",
    ],
    file,
  );
  expect(rgb.length).toBe(w * h * 3);
  return (x: number, y: number) => Array.from(rgb.subarray((y * w + x) * 3, (y * w + x) * 3 + 3));
}
