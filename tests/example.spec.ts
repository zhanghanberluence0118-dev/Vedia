import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Project } from "../src/types/vedia";

const root = "public/samples/last-train";

test("样片所有素材可读，帧数、时长及波形与工程记录匹配", async () => {
  const project: Project = JSON.parse(await readFile(join(root, "project.vedia.json"), "utf8"));
  expect(project.assets).toHaveLength(10);
  expect(project.episodes[0].cuts).toHaveLength(2);
  for (const asset of project.assets) {
    const info = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_type,codec_name,width,height,nb_frames,avg_frame_rate,duration",
          "-of",
          "json",
          join(root, asset.source_path),
        ],
        { encoding: "utf8" },
      ),
    );
    expect(info.streams[0].codec_type).toBe(asset.kind);
    expect(Number(info.streams[0].duration) * 1e6).toBe(asset.duration_us);
    expect((await readFile(join(root, asset.thumbnail_path!))).length).toBeGreaterThan(512);
    if (asset.kind === "video") {
      expect(info.streams[0]).toMatchObject({
        codec_name: "h264",
        width: 1280,
        height: 720,
        nb_frames: "100",
        avg_frame_rate: "25/1",
      });
      expect((await readFile(join(root, "strips", asset.id + ".jpg"))).length).toBeGreaterThan(512);
    }
  }
});

test("打开示例后能接戏换画面、撤销，重开会复用本地素材且示例本身未改变", async ({ page }) => {
  const assets = new Set<string>();
  let calls = 0;
  page.on("request", (r) => {
    if (r.url().includes("/samples/last-train/media/")) {
      assets.add(r.url());
      calls++;
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "打开示例《末班车》" }).click();
  const name = page.getByLabel("工程名称");
  await expect(name).toHaveValue("末班车");
  const read = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore: store, assembleEpisode } =
        await import("/src/store/useWorkbenchStore.ts");
      const { sampleSheet } = await import("/src/lib/sampleMedia.ts");
      const s = store.getState();
      const shots = assembleEpisode(s.project);
      return {
        active: shots[0]?.picture_take?.id,
        strip: sampleSheet(shots[0]?.picture_asset),
        count: shots.length,
      };
    });
  const initial = await read();
  expect(initial).toMatchObject({ active: "v1", count: 4 });
  expect(initial.strip).toMatch(/^blob:/);
  expect(assets.size).toBe(20);
  await page.keyboard.press("2");
  await expect.poll(async () => (await read()).active).toBe("v2");
  await page.keyboard.press("Control+z");
  expect(await read()).toEqual(initial);
  await name.fill("修改过的示例");
  await page.getByRole("button", { name: "工程管理" }).click();
  page.once("dialog", (prompt) => prompt.dismiss());
  await page.getByRole("button", { name: "试剪《末班车》" }).click();
  await expect(name).toHaveValue("修改过的示例");
  page.once("dialog", (prompt) => prompt.accept());
  await page.getByRole("button", { name: "试剪《末班车》" }).click();
  await expect(name).toHaveValue("末班车");
  expect(await read()).toEqual(initial);
  expect(calls).toBe(20);
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
});

test("示例加载缺少文件时保留当前工程、历史和选择", async ({ page }) => {
  await page.route("**/samples/last-train/media/5.mp4", (r) => r.fulfill({ status: 404 }));
  await page.goto("/");
  await page.getByLabel("工程名称").fill("正在剪辑");
  page.once("dialog", (prompt) => prompt.accept());
  await page.getByRole("button", { name: "打开示例《末班车》" }).click();
  await expect(page.getByRole("alert")).toContainText("示例打开失败");
  await expect(page.getByLabel("工程名称")).toHaveValue("正在剪辑");
  await page.getByRole("button", {name:/^撤销/}).click();
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名工程");
});

test("示例入口装载后可以离线播放并逐帧定位", async ({ page, context }) => {
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const video = page.getByLabel("节目监视器").locator("video").first();
  await expect(video).toHaveAttribute("src", /^blob:/);
  const h264 = await video.evaluate((v: HTMLVideoElement) =>
    v.canPlayType('video/mp4; codecs="avc1.64001f"'),
  );
  if (!h264) return; // Some Playwright Chromium distributions don't include AVC.
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.videoWidth)).toBe(1280);
  await context.setOffline(true);
  await page.keyboard.press("Space");
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0.12);
  await page.keyboard.press("k");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+Period");
  // The clock take starts 480 ms into its source. Moving ten frames at
  // 25 fps must advance the source to 880 ms and stay on the second shot.
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeCloseTo(0.88, 3);
  expect(
    await page.evaluate(async () => {
      const { useWorkbenchStore: store, assembleEpisode } =
        await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState();
      return s.playheadUs - assembleEpisode(s.project)[1].timeline_start_us;
    }),
  ).toBe(400_000);
});

test("晚潮的静帧版本、海潮与车厢声可独立编辑，示例来源相互隔离", async ({ page, context }) => {
  const requests = new Set<string>();
  page.on("request", (r) => {
    if (r.url().includes("/samples/")) requests.add(new URL(r.url()).pathname);
  });
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  const monitor = page.getByLabel("节目监视器").locator(".viewer-canvas img");
  await expect.poll(() => monitor.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(836);
  expect(requests.size).toBe(13);
  expect([...requests].every((path) => path.startsWith("/samples/late-tide/"))).toBe(true);
  await context.setOffline(true);
  await page.keyboard.press("ArrowRight");
  await expect(monitor).toHaveAttribute("alt", "车窗倒影");
  const original = await monitor.getAttribute("src");
  await page.keyboard.press("2");
  await expect(monitor).not.toHaveAttribute("src", original);
  await page.keyboard.press("Control+z");
  await expect(monitor).toHaveAttribute("src", original);
  expect(
    await page.evaluate(async () => {
      const { useWorkbenchStore: store, assembleEpisode } =
        await import("/src/store/useWorkbenchStore.ts");
      const { exampleBlob, examplePath, exampleFiles } = await import("/src/lib/example.ts");
      const p = store.getState().project;
      const a = p.assets[0];
      const file = await exampleFiles({ ...a, source_path: examplePath(a.source_path) });
      return {
        count: p.assets.length,
        clips: p.episodes[0].bgm_clips.length,
        duration: assembleEpisode(p).reduce((n, s) => n + s.duration_us, 0),
        blobs: p.assets.every(
          (a) => exampleBlob(a.source_path)?.size && exampleBlob(a.thumbnail_path)?.size,
        ),
        source: file?.source_path === a.source_path,
        unknown: await exampleFiles({ ...a, source_path: "../private" }),
      };
    }),
  ).toEqual({ count: 10, clips: 2, duration: 16_000_000, blobs: true, source: true, unknown: null });
});

test("地址参数不能指定示例工程以外的资源", async ({ page }) => {
  const external: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/samples/")) external.push(r.url());
  });
  await page.goto("/?example=../../private");
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名工程");
  expect(external).toEqual([]);
});
