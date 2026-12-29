import { test, expect } from "@playwright/test";
import { packPortable, unpackPortable } from "../src/lib/portable";
import { MANIFEST, PortableJob } from "../src/lib/portableIO";
import { writeZip } from "../src/lib/portableZip";
import type { Asset, Project } from "../src/types/vedia";

function source(n: number): Asset {
  return {
    id: "src-" + n,
    kind: "image",
    source_path: "media/" + n + ".png",
    thumbnail_path: null,
    file_name: "image-" + n + ".png",
    width: 2,
    height: 2,
    duration_us: 1e6,
    has_audio: false,
  };
}

function project(): Project {
  return {
    schema_version: 2,
    id: "p",
    name: "演示",
    created_at: "2026-01-01",
    updated_at: "2026-01-02",
    settings: { width: 1280, height: 720, audio_sample_rate: 48000, aspect: "16:9", fps: "25/1" },
    active_episode_id: "e",
    episodes: [{ id: "e", title: "第一集", number: 1, scenes: [], bgm_clips: [] }],
    assets: [source(1), source(2)],
  };
}

// Use valid ZIP checksums even when the manifest itself is
// invalid. This exercises document validation independently of damaged bytes.
async function stored(document: unknown) {
  const data = document instanceof Blob ? document : new Blob([JSON.stringify(document)]);
  const files = new Map<string, Blob>([[MANIFEST, data]]);
  for (const asset of project().assets) files.set(asset.source_path, new Blob(["123456789"]));
  return writeZip(files, project().updated_at, new PortableJob({}));
}

const enc = new TextEncoder();
const dec = new TextDecoder();
interface Row {
  local: number;
  central: number;
  data: number;
  length: number;
  name: string;
}

function inspect(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  let p = view.getUint32(end + 16, true);
  const rows: Row[] = [];
  while (p < end) {
    const local = view.getUint32(p + 42, true);
    const length = view.getUint16(p + 28, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + length));
    rows.push({ central: p, local, data: local + 30 + length, length, name });
    p += 46 + length;
  }
  function rename(row: Row, template: string) {
    const count = row.length - enc.encode(template).length + 1;
    const target = enc.encode(template.replace("@", "x".repeat(count)));
    expect(target.length).toBe(row.length);
    bytes.set(target, row.central + 46);
    bytes.set(target, row.local + 30);
  }
  return { bytes, view, end, rows, rename };
}

async function fixture() {
  const doc = project();
  for (const [i, asset] of doc.assets.entries())
    asset.file_name = "example-" + "a".repeat(48) + i + ".png";
  const blob = await packPortable(doc, () => new Blob(["123456789"]));
  return new Uint8Array(await blob.arrayBuffer());
}

test("篡改数据、路径和文件头均拒绝，已知字节的 CRC32 符合 ZIP 约定", async () => {
  const bytes = await fixture();
  const { view, rows } = inspect(bytes);
  expect(view.getUint32(rows[1].central + 16, true)).toBe(0xcbf43926);
  for (const row of rows) {
    const badBody = bytes.slice();
    badBody[row.data] ^= 1;
    await expect(unpackPortable(new Blob([badBody]))).rejects.toThrow(/CRC32/);
    for (const offset of [0, 6, 8, 14, 18, 22, 26, 28, 30]) {
      const changed = bytes.slice();
      changed[row.local + offset] ^= 1;
      await expect(unpackPortable(new Blob([changed]))).rejects.toThrow(/文件头|路径/);
    }
  }
});

test("路径不能越出 media、混用分隔符、伪装为系统文件或携带控制字符", async () => {
  const bytes = await fixture();
  for (const pattern of [
    "../@.png",
    "/@.png",
    "C:/@.png",
    "https://example.invalid/@.png",
    "media/../@.png",
    "media/..\\@.png",
    "media/%2e%2e/@.png",
    "media/．．/@.png",
    "media//@.png",
    "media/sub /@.png",
    "media/CON/@.png",
    "media/aux.png/@.png",
    "media/a:@.png",
    "media/\u0000@.png",
    "media/\u202e@.png",
    "media/\ufeff@.png",
    "media/\u200d..\u200d/@.png",
    "media/\u200c.hidden/@.png",
    "media/.hidden/@.png",
    "media/dir./@.png",
    "media/@.html",
    "media/@.svg",
    "media/@.lnk",
    "media/@.command",
  ]) {
    const changed = bytes.slice();
    const { rename, rows } = inspect(changed);
    rename(rows[1], pattern);
    await expect(unpackPortable(new Blob([changed])), pattern).rejects.toThrow(/路径|目录|格式/);
  }
  const changed = bytes.slice();
  changed[inspect(changed).rows[1].central + 46] = 0xff;
  await expect(unpackPortable(new Blob([changed]))).rejects.toThrow(/UTF-8/);
});

test("精确、大小写、Unicode 兼容字形和文件目录冲突均拒绝", async () => {
  const bytes = await fixture();
  for (const [a, b] of [
    ["media/@.png", "media/@.png"],
    ["media/Abc@.png", "media/aBc@.PNG"],
    ["media/oﬃce@.png", "media/office@.png"],
    ["media/o\u200c@.png", "media/o\u200d@.png"],
  ]) {
    const changed = bytes.slice();
    const { rename, rows } = inspect(changed);
    rename(rows[1], a);
    rename(rows[2], b);
    await expect(unpackPortable(new Blob([changed]))).rejects.toThrow(/重复|冲突/);
  }
  const bytes2 = new Uint8Array(await (await stored(project())).arrayBuffer());
  const { rename, rows } = inspect(bytes2);
  rename(rows[0], "media/1.png/@.png");
  await expect(unpackPortable(new Blob([bytes2]))).rejects.toThrow(/文件夹|重复|冲突/);
});

test("拒绝符号链接、加密、压缩、尺寸越界、重叠记录与未声明的尾数据", async () => {
  const bytes = await fixture();
  type Edit = (layout: ReturnType<typeof inspect>) => void;
  const edits: Edit[] = [
    ({ view, rows }) => view.setUint32(rows[1].central + 38, 0o120644 << 16, true),
    ({ view, rows }) => view.setUint32(rows[1].central + 38, 0x10, true),
    ({ view, rows }) => view.setUint16(rows[1].central + 8, 1, true),
    ({ view, rows }) => view.setUint16(rows[1].central + 8, 8, true),
    ({ view, rows }) => view.setUint16(rows[1].central + 10, 8, true),
    ({ view, rows }) => view.setUint32(rows[1].central + 24, 0xffff_ffff, true),
    ({ view, rows }) => view.setUint16(rows[1].central + 28, 0xffff, true),
    ({ view, rows }) => view.setUint16(rows[1].central + 30, 1, true),
    ({ view, rows }) => view.setUint32(rows[2].central + 42, rows[1].local, true),
    ({ view, rows }) => view.setUint32(rows[1].central + 42, 0xffff_fffd, true),
    ({ view, end }) => view.setUint32(end + 12, 0xffff_ffff, true),
    ({ view, end }) => view.setUint32(end + 16, 0xffff_ffff, true),
    ({ view, end }) => view.setUint16(end + 4, 1, true),
    ({ view, end }) => view.setUint16(end + 8, 0xffff, true),
    ({ view, end }) => view.setUint16(end + 10, 0xffff, true),
    ({ view, end }) => view.setUint16(end + 20, 1, true),
  ];
  for (const edit of edits) {
    const changed = bytes.slice();
    edit(inspect(changed));
    await expect(unpackPortable(new Blob([changed]))).rejects.toThrow(/便携工程包/);
  }
  const large = bytes.slice();
  const { view, rows } = inspect(large);
  for (const offset of [20, 24]) view.setUint32(rows[0].central + offset, 32 * 1024 * 1024 + 1, true);
  await expect(unpackPortable(new Blob([large]))).rejects.toThrow(/32 MiB/);
  for (const cut of [0, 1, 12, 22, bytes.length - 1]) {
    await expect(unpackPortable(new Blob([bytes.subarray(0, cut)]))).rejects.toThrow(/便携工程包/);
  }
  await expect(unpackPortable(new Blob([bytes, "tail"]))).rejects.toThrow(/便携工程包/);
});

test("清单校验不接受非法 JSON、未知工程版本、失效编号、错误格式和未登记媒体", async () => {
  await expect(unpackPortable(await stored(new Blob(["{"])))).rejects.toThrow(/JSON/);
  await expect(unpackPortable(await stored(new Blob([new Uint8Array([0xff])])))).rejects.toThrow(
    /UTF-8/,
  );
  const edits: [(doc: Project) => void, RegExp][] = [
    [(d) => (d.schema_version = 99), /v2/],
    [(d) => (d.active_episode_id = "missing"), /当前集/],
    [(d) => (d.assets[0].id = d.assets[1].id), /编号重复/],
    [(d) => (d.assets[0].duration_us = -1), /素材信息/],
    [(d) => (d.assets[0].width = -1), /素材信息/],
    [(d) => (d.assets[0].kind = "audio"), /素材类型/],
    [(d) => (d.assets[0].source_path = "media/other.png"), /不在包内/],
    [(d) => (d.assets[0].thumbnail_path = "media/other.jpg"), /不在包内/],
    [(d) => (d.assets[0].source_path = "https://example.invalid/image.png"), /目录/],
    [(d) => (d.assets[0].thumbnail_path = "media/../image.jpg"), /路径/],
    [(d) => d.assets.pop(), /未登记/],
  ];
  for (const [edit, pattern] of edits) {
    const doc = project();
    edit(doc);
    await expect(unpackPortable(await stored(doc))).rejects.toThrow(pattern);
  }
});

test("超过 1 MiB 的目录、清单均按块读取，末条记录损坏也能识别", async () => {
  const doc = project();
  doc.assets = Array.from({ length: 4200 }, (_, i) => ({
    ...source(i),
    source_path: "media/" + i + "-" + "a".repeat(200) + ".png",
  }));
  const files = new Map<string, Blob>([[MANIFEST, new Blob([JSON.stringify(doc)])]]);
  for (const asset of doc.assets) files.set(asset.source_path, new Blob(["sample"]));
  const zip = await writeZip(files, doc.updated_at, new PortableJob({}));
  const trailer = new DataView(await zip.slice(-22).arrayBuffer());
  const limit = 1024 * 1024;
  expect(trailer.getUint32(12, true)).toBeGreaterThan(limit);
  expect(files.get(MANIFEST)!.size).toBeGreaterThan(limit);
  class Chunked extends Blob {
    override slice(start?: number, end?: number, type?: string) {
      return new Chunked([super.slice(start, end, type)], { type });
    }
    override arrayBuffer() {
      if (this.size > limit) throw new Error("oversize read");
      return super.arrayBuffer();
    }
  }
  const read = await unpackPortable(new Chunked([zip]));
  expect(read.files.size).toBe(doc.assets.length);
  const last = doc.assets.at(-1)!.source_path;
  expect(await read.files.get(last)!.text()).toBe("sample");
  const changed = new Chunked([zip.slice(0, -23), new Uint8Array([0xff]), zip.slice(-22)]);
  await expect(unpackPortable(changed)).rejects.toThrow(/UTF-8/);
});

test("最后一份素材校验失败时进度不会提前显示全部通过", async () => {
  const bytes = await fixture();
  const last = inspect(bytes).rows.at(-1)!;
  bytes[last.data] ^= 1;
  let complete = false;
  await expect(
    unpackPortable(new Blob([bytes]), {
      onProgress: (p) => {
        if (p.filesDone === p.filesTotal) complete = true;
      },
    }),
  ).rejects.toThrow(/CRC32/);
  expect(complete).toBe(false);
});
