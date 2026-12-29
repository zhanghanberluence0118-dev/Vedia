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

test("WebM 索引随片尾丢失时只按完整块定位可读片头，未知长度的流保持原样", async ({}, info) => {
  for (const codec of ["libopus", "libvorbis"]) {
    const path = info.outputPath(codec + ".webm");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=160x90:r=25:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=r=48000:d=2",
      "-threads",
      "1",
      "-g",
      "8",
      "-c:v",
      "libvpx",
      "-c:a",
      codec,
      "-y",
      path,
    ]);
    const bytes = readFileSync(path);
    const table = packets(path);
    const target = table.find((p) => p.codec_type === "video" && Number(p.pts_time) >= 1.25)!;
    const full = new Blob([bytes], { type: "video/webm" });
    const partial = full.slice(0, Number(target.pos) + 7, full.type);
    const expected = Buffer.from(await partial.arrayBuffer());
    expect(await cameraCoverage(full, { picture: 1.7, sound: 1.72 })).toBe("intact");
    expect(await cameraCoverage(partial, { picture: 1.72 })).toBe("missing");
    expect(await cameraCoverage(partial, { sound: 1.7 })).toBe("missing");
    const result = await cameraCoverage(partial, { picture: 0.799999, sound: 0.8 });
    if (!(result instanceof Blob)) throw Error("可读片头未保留");
    expect(Buffer.from(await partial.arrayBuffer()).equals(expected)).toBe(true);
    const render = (media: Buffer) =>
      execFileSync(
        "ffmpeg",
        [
          "-v",
          "error",
          "-threads",
          "1",
          "-i",
          "pipe:0",
          "-t",
          "0.8",
          "-map",
          "0:v:0",
          "-map",
          "0:a:0",
          "-threads",
          "1",
          "-f",
          "framemd5",
          "pipe:1",
        ],
        { input: media },
      )
        .toString()
        .split("\n")
        .filter((row) => row && !row.startsWith("#"));
    const reference = render(bytes);
    expect(reference.length).toBeGreaterThan(40);
    expect(render(Buffer.from(await result.arrayBuffer()))).toEqual(reference);
    // All size bits set is an open-ended Segment. It carries no promise
    // that a later packet exists.
    const at = expected.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67])) + 4;
    expect(expected[at]).toBe(1);
    expected.fill(255, at + 1, at + 8);
    const live = new Blob([expected], { type: "video/webm" });
    expect(await cameraCoverage(live, { picture: 1.72 })).toBe("intact");
  }
});
