import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { box, pictureTiming } from "../src/lib/browserRenderTiming";
import { marker } from "./stillFixtures";

function payload(bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < view.byteLength;) {
    const entry = box(view, at)!;
    if (entry.type === "mdat")
      return Buffer.from(bytes.buffer, bytes.byteOffset + entry.start, entry.end - entry.start);
    at = entry.end;
  }
  throw Error("测试源缺少媒体数据");
}

test("MP4 和 MOV 同时保留错位起点、稀疏长持帧和较长的音尾，解码副本只动电影头", async ({}, info) => {
  const input = info.outputPath("sparse.mp4");
  marker(input, "25", true);
  for (const [name, v, a] of [
    ["late.mp4", "0.333333", "0"],
    ["both.mov", "0.333333", "0.7"],
    ["tail.mp4", "0", "0"],
  ]) {
    const path = info.outputPath(name);
    const mov = name.endsWith("mov");
    execFileSync("ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      "-threads",
      "1",
      "-itsoffset",
      v,
      "-i",
      input,
      "-itsoffset",
      a,
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=48000:cl=mono:d=2.8",
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "copy",
      "-c:a",
      mov ? "pcm_s16le" : "aac",
      path,
    ]);
    const probe = (file: string, entries: string) =>
      JSON.parse(
        execFileSync("ffprobe", ["-v", "error", "-show_entries", entries, "-of", "json", file], {
          encoding: "utf8",
        }),
      );
    const source = probe(input, "stream=index,codec_type,duration");
    const { format, streams, packets } = probe(
      path,
      "format=start_time,duration:stream=index,codec_type,start_time,duration:packet=pts_time,duration_time,stream_index",
    );
    const video = streams.find((s: { codec_type: string }) => s.codec_type === "video");
    const audio = streams.find((s: { codec_type: string }) => s.codec_type === "audio");
    const bytes = Uint8Array.from(readFileSync(path));
    const file = new Blob([bytes], { type: mov ? "video/quicktime" : "video/mp4" });
    const timing = await pictureTiming(file);
    const rawStart = Number(video.start_time);
    const start = rawStart - Number(format.start_time);
    // Lossless remux must keep the source presentation length. FFmpeg 8 can
    // rewrite stream/format duration from max(pts + decode duration), which is
    // not the edited picture span of a reordered VFR track.
    const length = Number(
      source.streams.find((s: { codec_type: string }) => s.codec_type === "video").duration,
    );
    const audioStart = Number(audio.start_time) - Number(format.start_time);
    const movieSeconds = Math.max(start + length, audioStart + Number(audio.duration));
    expect(timing.start).toBeCloseTo(start, 5);
    expect(timing.end).toBeCloseTo(start + length, 4);
    expect(Math.abs(timing.movieSeconds! - movieSeconds)).toBeLessThan(0.002);
    expect(timing.source).not.toBe(file);
    const isolated = new Uint8Array(await timing.source.arrayBuffer());
    expect(isolated.length).toBe(bytes.length);
    expect(payload(isolated).equals(payload(bytes))).toBe(true);
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
    const pts = packets
      .filter((p: { stream_index: number }) => p.stream_index === video.index)
      .map((p: { pts_time: string }) => Number(p.pts_time))
      .sort((a: number, b: number) => a - b);
    const cell = (time: number) =>
      pts.reduce((index: number, point: number, i: number) => (point <= time ? i : index), 0);
    const count = Math.round(movieSeconds * 25);
    const samples = Array.from({ length: count }, (_, i) => (i + 0.5) / 25 - 1e-6);
    const expected = samples.map((t) => cell(t + Number(format.start_time)));
    expect(samples.map((t) => cell(timing.originalAnchor!(t)))).toEqual(expected);
    expect(samples.map((t) => cell(timing.anchor!(t) + rawStart))).toEqual(expected);
    expect(timing.anchor!(samples[count - 1])).toBeLessThan(length);
  }
});

test("解码器接管不完整、超大和未知的电影头，不将素材整体读入内存", async () => {
  const large = new Uint8Array(2 * 1024 * 1024 + 8);
  new DataView(large.buffer).setUint32(0, large.length);
  large.set([109, 111, 111, 118], 4);
  for (const data of [
    large,
    new Uint8Array([0, 0, 0, 18, 109, 111, 111, 118]),
    new Uint8Array([0, 0, 0, 8, 109, 111, 111, 118]),
  ]) {
    const file = new Blob([data], { type: "video/mp4" });
    const spans: number[] = [];
    const slice = file.slice.bind(file);
    file.slice = (...args) => {
      const part = slice(...args);
      spans.push(part.size);
      return part;
    };
    const result = await pictureTiming(file);
    expect(result.source).toBe(file);
    expect(result.anchor).toBeUndefined();
    expect(Math.max(...spans)).toBeLessThanOrEqual(16);
  }
});
