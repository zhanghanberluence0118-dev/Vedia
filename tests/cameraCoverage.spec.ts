import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cameraCoverage } from "../src/lib/browserCameraCoverage";
import { marker } from "./stillFixtures";

type Packet = { pos: string; pts_time: string; codec_type: "video" | "audio" };
function packets(path: string): Packet[] {
  return JSON.parse(
    execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "packet=pos,pts_time,codec_type", "-of", "json", path],
      { encoding: "utf8" },
    ),
  ).packets;
}

test("截断在完整包边界时，按最早缺失的显示帧检查 B 帧和独立原声轨", async ({}, info) => {
  const original = info.outputPath("numbered.mp4");
  marker(original);
  for (const name of ["numbered-aac.mp4", "numbered-pcm.mov"]) {
    const path = info.outputPath(name);
    const mov = name.endsWith(".mov");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-threads",
      "1",
      "-i",
      original,
      "-f",
      "lavfi",
      "-i",
      "sine=r=48000:d=2",
      "-c:v",
      "copy",
      "-c:a",
      mov ? "pcm_s16le" : "aac",
      "-movflags",
      "faststart",
      "-y",
      path,
    ]);
    const type = mov ? "video/quicktime" : "video/mp4";
    const bytes = readFileSync(path);
    const full = new Blob([bytes], { type });
    expect(await cameraCoverage(full, { picture: 1.999, sound: 2 })).toBe("intact");
    const table = packets(path).sort((a, b) => Number(a.pos) - Number(b.pos));
    let reordered = 0,
      checked = 0;
    for (let i = 1; i < table.length; i++) {
      const earlier = table.slice(0, i);
      const later = table.slice(i);
      const missing = (kind: string) =>
        Math.min(...later.filter((p) => p.codec_type === kind).map((p) => Number(p.pts_time)));
      const v = missing("video"),
        a = missing("audio");
      if (!Number.isFinite(v + a) || v < 0.1 || a < 0.1) continue;
      if (earlier.some((p) => p.codec_type === "video" && Number(p.pts_time) > v)) reordered++;
      const short = full.slice(0, Number(table[i].pos), type);
      const label = name + " " + i + " " + v + " / " + a;
      expect(await cameraCoverage(short, { picture: v - 0.00001, sound: a - 0.00001 }), label).toBe(
        "covered",
      );
      expect(await cameraCoverage(short, { picture: v + 0.00001 }), label).toBe("missing");
      expect(await cameraCoverage(short, { sound: a + 0.0001 }), label).toBe("missing");
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
    expect(reordered).toBeGreaterThan(0);
  }
});

test("只把有明确长度且超出文件末尾的 mdat 判为缺失，普通大文件只读顶层盒头", async () => {
  const reads: number[] = [];
  class Header extends Blob {
    override slice(start?: number, end?: number, type?: string) {
      const part = super.slice(start, end, type);
      reads.push(part.size);
      return part;
    }
    override arrayBuffer(): Promise<ArrayBuffer> {
      throw new Error("不应读取整条原件");
    }
  }
  for (const [size, expected] of [
    [0, "intact"],
    [1, "missing"],
    [1024, "intact"],
    [1025, "missing"],
  ] as const) {
    const head = new DataView(new ArrayBuffer(16));
    head.setUint32(0, size);
    head.setUint32(4, 0x6d646174);
    head.setBigUint64(8, 2n ** 40n);
    const file = new Header([head, new Uint8Array(1008)], { type: "video/mp4" });
    expect(await cameraCoverage(file, { picture: 1 })).toBe(expected);
  }
  expect(reads).toEqual([16, 16, 16, 16]);
});
