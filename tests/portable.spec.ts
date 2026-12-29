import { test, expect } from "@playwright/test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { packPortable, unpackPortable, type PortableProgress } from "../src/lib/portable";
import type { Asset, Project } from "../src/types/vedia";

const root = "public/samples/last-train";
async function original(): Promise<Project> {
  return JSON.parse(await readFile(join(root, "project.vedia.json"), "utf8"));
}

async function fixture() {
  const project = await original();
  project.assets[0].file_name = "第一幕 · 雨中候车 🌧.mp4";
  const files = new Map<string, Blob>();
  for (const a of project.assets) {
    for (const path of [a.source_path, a.thumbnail_path]) {
      if (path && !files.has(path)) files.set(path, new Blob([await readFile(join(root, path))]));
    }
  }
  return { project, files };
}

async function mediaBin(assets: Asset[]) {
  const p = await original();
  p.assets = assets;
  const e = p.episodes[0];
  e.scenes[0].shots = [];
  e.bgm_clips = [];
  e.cuts = [];
  return p;
}

function image(n: number): Asset {
  return {
    id: "id-" + n,
    kind: "image",
    source_path: "blob:local-" + n,
    thumbnail_path: "blob:local-" + n,
    file_name: "镜头.png",
    width: 320,
    height: 180,
    duration_us: 3e6,
    has_audio: false,
  };
}

async function equalBytes(a: Blob, b: Blob) {
  expect(a.size).toBe(b.size);
  const left = new Uint8Array(await a.arrayBuffer());
  const right = new Uint8Array(await b.arrayBuffer());
  expect(Buffer.compare(left, right)).toBe(0);
}

test("真实示例逐文件往返，保留剪辑方案、原始素材名及各自类型，重复打包不改内容", async () => {
  const { project, files } = await fixture();
  const saved = structuredClone(project);
  const progress: PortableProgress[] = [];
  const options = { onProgress: (event: PortableProgress) => progress.push(event) };
  const archive = await packPortable(project, async (url) => files.get(url), options);
  expect(archive.type).toBe("application/zip");
  expect(project).toEqual(saved);
  const got = await unpackPortable(archive, options);
  expect(got.files.size).toBe(files.size);
  expect(got.files.has("project.vedia.json")).toBe(false);
  expect({ ...got.project, assets: [] }).toEqual({ ...project, assets: [] });
  expect(got.project.assets[0].source_path).toContain("第一幕 · 雨中候车 🌧.mp4");
  for (const [i, asset] of got.project.assets.entries()) {
    const source = project.assets[i];
    const { source_path, thumbnail_path } = asset;
    expect(asset).toEqual({ ...source, source_path, thumbnail_path });
    expect(source_path).toMatch(/^media\//);
    expect(thumbnail_path).toMatch(/^media\/thumbnails\//);
    const media = got.files.get(source_path)!;
    const thumb = got.files.get(thumbnail_path!)!;
    expect(media.type.startsWith(asset.kind + "/")).toBe(true);
    expect(thumb.type).toMatch(/^image\//);
    await equalBytes(media, files.get(source.source_path)!);
    await equalBytes(thumb, files.get(source.thumbnail_path!)!);
  }
  for (const phase of ["prepare", "pack", "unpack"]) {
    const events = progress.filter((p) => p.phase === phase);
    expect(events[0].filesDone).toBe(0);
    for (const [i, p] of events.entries()) {
      if (i) expect(p.loaded).toBeGreaterThanOrEqual(events[i - 1].loaded);
      expect(p.loaded).toBeLessThanOrEqual(p.total);
    }
    const end = events.at(-1)!;
    expect(end.filesDone).toBe(end.filesTotal);
    expect(end.loaded).toBe(end.total);
    if (phase !== "prepare") expect(end.loaded).toBeGreaterThan(1000000);
  }
  const again = await packPortable(got.project, (path) => got.files.get(path));
  await equalBytes(archive, again);
});

test("系统 unzip 可验证和解包，中文工程路径与真实视频可直接读取", async ({}, info) => {
  const available = spawnSync("unzip", ["-v"]);
  test.skip(available.error?.code === "ENOENT", "本机未安装 unzip");
  const { project, files } = await fixture();
  const archive = await packPortable(project, (url) => files.get(url));
  const zip = info.outputPath("末班车.vedia.zip"),
    folder = info.outputPath("展开");
  await writeFile(zip, new Uint8Array(await archive.arrayBuffer()));
  execFileSync("unzip", ["-tqq", zip]);
  execFileSync("unzip", ["-qq", zip, "-d", folder]);
  const disk: Project = JSON.parse(await readFile(join(folder, "project.vedia.json"), "utf8"));
  expect(disk.assets[0].source_path).toContain("雨中候车");
  for (const a of disk.assets) {
    for (const path of [a.source_path, a.thumbnail_path!]) {
      expect(path).toMatch(/^media\//);
      expect((await readFile(join(folder, path))).length).toBeGreaterThan(0);
    }
  }
  const codec = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type",
      "-of",
      "csv=p=0",
      join(folder, disk.assets[0].source_path),
    ],
    { encoding: "utf8" },
  );
  expect(codec.trim()).toBe("video");
});

test("千个同名小文件独立保存，重复素材和图片缩略图只请求同一份内容", async () => {
  const assets = Array.from({ length: 1000 }, (_, i) => image(i));
  assets[0].file_name = "../CON:片段#" + "窗前🍃".repeat(90) + ".PNG";
  assets.push({ ...assets[1], id: "other-id" });
  const project = await mediaBin(assets);
  let calls = 0;
  const bytes = new Blob(["fixture"], { type: "image/png" });
  const archive = await packPortable(project, () => {
    calls++;
    return bytes;
  });
  const result = await unpackPortable(archive);
  expect(calls).toBe(1000);
  expect(result.files.size).toBe(1000);
  const out = result.project.assets;
  expect(out).toHaveLength(1001);
  expect(out.at(-1)?.source_path).toBe(out[1].source_path);
  expect(out[0].file_name).toBe(assets[0].file_name);
  expect(out[0].source_path).not.toMatch(/\.\.|[:#]/);
  expect(Buffer.byteLength(out[0].source_path, "utf8")).toBeLessThan(150);
  expect(out.every((a) => a.thumbnail_path === a.source_path && result.files.has(a.source_path))).toBe(
    true,
  );
});

test("空分镜工程可备份，缺少缩略图时保留原件，缺失或为空的原件明确报错", async () => {
  const project = await mediaBin([]);
  const empty = await unpackPortable(await packPortable(project, () => undefined));
  expect(empty.project).toEqual(project);
  expect(empty.files.size).toBe(0);
  const single = await mediaBin([{ ...image(1), thumbnail_path: "blob:no-preview" }]);
  const archive = await packPortable(single, (url) =>
    url === "blob:no-preview" ? undefined : new Blob(["image"]),
  );
  const out = await unpackPortable(archive);
  expect(out.project.assets[0].thumbnail_path).toBeNull();
  expect(out.files.size).toBe(1);
  await expect(packPortable(single, () => undefined)).rejects.toThrow(/缺少素材.*镜头/);
  await expect(packPortable(single, () => new Blob())).rejects.toThrow(/缺少素材/);
  await expect(packPortable(single, () => Promise.reject(new Error("read fault")))).rejects.toThrow(
    /无法读取/,
  );
});

test("读取异步素材期间项目仍可编辑，保留保存开始时的名称和原始格式", async () => {
  const project = await mediaBin([
    { ...image(1), file_name: "夜间 👨‍👩‍👦", source_path: "media/night.PNG", thumbnail_path: null },
  ]);
  const original = project.name;
  const pending = packPortable(project, async (path) => {
    expect(path).toBe("media/night.PNG");
    return new Blob(["image"]);
  });
  project.name = "新版本";
  project.assets.length = 0;
  const out = await unpackPortable(await pending);
  expect(out.project.name).toBe(original);
  expect(out.project.assets[0].source_path).toMatch(/夜间 👨‍👩‍👦\.png$/);
  expect(project.name).toBe("新版本");
  expect(project.assets).toHaveLength(0);
});

test("打包和打开只分块读取媒体，体积超限时不读原片", async () => {
  let largest = 0;
  class BoundedBlob extends Blob {
    override slice(start?: number, end?: number, type?: string) {
      return new BoundedBlob([super.slice(start, end, type)], { type });
    }
    override arrayBuffer() {
      largest = Math.max(largest, this.size);
      if (this.size > 1048576) throw new Error("unexpected full copy");
      return super.arrayBuffer();
    }
  }
  const project = await mediaBin([image(1)]);
  const original = new BoundedBlob([new Uint8Array(3 * 1048576 + 17)]);
  const zip = await packPortable(project, () => original);
  const result = await unpackPortable(new BoundedBlob([zip]));
  expect(result.files.values().next().value!.size).toBe(original.size);
  expect(largest).toBe(1048576);
  largest = 0;
  const huge = Object.defineProperty(new BoundedBlob(["x"]), "size", { value: 2 ** 32 });
  await expect(packPortable(project, () => huge)).rejects.toThrow(/4 GiB/);
  await expect(unpackPortable(huge)).rejects.toThrow(/4 GiB/);
  expect(largest).toBe(0);
});

test("取消覆盖开始前、等待异步素材和分块校验，取消后可重新打开", async () => {
  const project = await mediaBin([image(1)]);
  const source = new Blob([new Uint8Array(2 * 1048576 + 1)]);
  const zip = await packPortable(project, () => source);
  const canceled = { name: "AbortError" };
  const before = new AbortController();
  before.abort();
  let called = false;
  await expect(
    packPortable(
      project,
      () => {
        called = true;
        return source;
      },
      { signal: before.signal },
    ),
  ).rejects.toMatchObject(canceled);
  await expect(unpackPortable(zip, { signal: before.signal })).rejects.toMatchObject(canceled);
  expect(called).toBe(false);

  const waiting = new AbortController();
  const pending = packPortable(project, () => new Promise<Blob>(() => {}), { signal: waiting.signal });
  waiting.abort();
  await expect(pending).rejects.toMatchObject(canceled);
  for (const phase of ["pack", "unpack"]) {
    const controller = new AbortController();
    const options = {
      signal: controller.signal,
      onProgress: (p: PortableProgress) => {
        if (p.phase === phase && p.loaded > 0) controller.abort();
      },
    };
    const work =
      phase === "pack" ? packPortable(project, () => source, options) : unpackPortable(zip, options);
    await expect(work).rejects.toMatchObject(canceled);
  }
  expect((await unpackPortable(zip)).files.size).toBe(1);
});
