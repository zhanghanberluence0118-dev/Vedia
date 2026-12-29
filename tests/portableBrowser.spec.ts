import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { packPortable } from "../src/lib/portable";
import type { Project } from "../src/types/vedia";

async function load(page: Page) {
  await page.goto("/");
  await page.evaluate(async () => {
    const api = await import("/src/lib/portable.ts");
    Object.assign(window, { portableAPI: api });
  });
  const requests: string[] = [];
  page.on("request", (r) => {
    if (/^https?:/.test(r.url())) requests.push(r.url());
  });
  await page.context().setOffline(true);
  return requests;
}

test("无网络时打开本地 File、预览缩略图并下载，原件和工程说明逐字节一致", async ({ page }, info) => {
  const root = "public/samples/last-train";
  const doc: Project = JSON.parse(await readFile(join(root, "project.vedia.json"), "utf8"));
  doc.assets[0].file_name = "第 1 镜 · 红伞.mp4";
  const source = await packPortable(doc, async (name) => new Blob([await readFile(join(root, name))]));
  const original = new Uint8Array(await source.arrayBuffer());
  const path = info.outputPath("原件.vedia.zip");
  await writeFile(path, original);
  const requests = await load(page);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "backup-fixture";
    document.body.append(input);
  });
  await page.locator("#backup-fixture").setInputFiles(path);
  const result = await page.evaluate(async () => {
    const { packPortable, unpackPortable } = (window as any)
      .portableAPI as typeof import("../src/lib/portable");
    const archive = document.querySelector<HTMLInputElement>("#backup-fixture")!.files![0];
    const opened = await unpackPortable(archive);
    const urls = new Map<string, string>();
    const files = new Map<string, Blob>();
    for (const [path, file] of opened.files) {
      const url = URL.createObjectURL(file);
      urls.set(path, url);
      files.set(url, file);
    }
    for (const a of opened.project.assets) {
      a.source_path = urls.get(a.source_path)!;
      a.thumbnail_path = urls.get(a.thumbnail_path!)!;
    }
    const first = opened.project.assets[0];
    const still = new Image();
    still.src = first.thumbnail_path!;
    await still.decode();
    const play = files.get(first.source_path)!;
    const zip = await packPortable(opened.project, (url) => files.get(url));
    for (const url of urls.values()) URL.revokeObjectURL(url);
    const link = document.createElement("a");
    link.id = "backup-link";
    link.href = URL.createObjectURL(zip);
    link.download = "重新保存.vedia.zip";
    link.textContent = "下载本地备份";
    document.body.prepend(link);
    return {
      name: opened.project.name,
      count: files.size,
      type: play.type,
      width: still.naturalWidth,
      size: zip.size,
    };
  });
  expect(result).toEqual({
    name: doc.name,
    count: 20,
    type: "video/mp4",
    width: expect.any(Number),
    size: source.size,
  });
  expect(result.width).toBeGreaterThan(0);
  const pending = page.waitForEvent("download");
  await page.locator("#backup-link").evaluate((el: HTMLElement) => el.click());
  const download = await pending;
  expect(download.suggestedFilename()).toBe("重新保存.vedia.zip");
  const saved = info.outputPath("重新保存.vedia.zip");
  await download.saveAs(saved);
  expect(Buffer.compare(original, await readFile(saved))).toBe(0);
  expect(requests).toEqual([]);
});

test("浏览器千个素材往返时事件循环可用，缺失的远程引用不会触发请求", async ({ page }) => {
  const requests = await load(page);
  const result = await page.evaluate(async () => {
    const { packPortable, unpackPortable } = (window as any)
      .portableAPI as typeof import("../src/lib/portable");
    const sample = new Blob(["sample"], { type: "image/png" });
    const assets = Array.from({ length: 1000 }, (_, i) => ({
      id: "picture-" + i,
      file_name: "场景.png",
      kind: "image" as const,
      source_path: "blob:test-" + i,
      thumbnail_path: null,
      width: 24,
      height: 24,
      has_audio: false,
      duration_us: 2e6,
    }));
    const project: Project = {
      schema_version: 2,
      id: "p",
      name: "千镜",
      created_at: "2026-02-01",
      updated_at: "2026-02-01",
      assets,
      settings: { width: 1280, height: 720, aspect: "16:9", fps: "25/1", audio_sample_rate: 48000 },
      active_episode_id: "e",
      episodes: [{ id: "e", number: 1, title: "第一集", scenes: [], bgm_clips: [] }],
    };
    let timer = false;
    setTimeout(() => (timer = true), 0);
    const zip = await packPortable(project, () => sample);
    const packaged = await unpackPortable(zip);
    let missing = "";
    project.assets[0].source_path = "https://example.invalid/unknown.png";
    try {
      await packPortable(project, () => undefined);
    } catch (e) {
      missing = String(e);
    }
    return { count: packaged.files.size, timer, missing };
  });
  expect(result.count).toBe(1000);
  expect(result.timer).toBe(true);
  expect(result.missing).toContain("场景.png");
  expect(requests).toEqual([]);
});
