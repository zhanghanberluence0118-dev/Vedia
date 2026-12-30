import { test, expect, type Page } from "@playwright/test";
import { macDesktop } from "./nativeDesktop";
import { marker, readStill, codeAt } from "./stillFixtures";
import { samplePosition, sheetGrid, sheetRanges, pageCount } from "../src/lib/contactSheet";
import { stillClock } from "../src/lib/still";
import type { AssembledShot } from "../src/types/vedia";

test("整集、倒选和标记区间按剪辑顺序排版，在半帧切点、片尾和分数帧率不越界", () => {
  const shots = [0, 510000, 1035000, 1520000].map((start, i, all) => ({
    shot_id: "shot-" + i,
    timeline_start_us: start,
    duration_us: (all[i + 1] ?? 2000000) - start,
    title: "镜头 " + (i + 1),
  })) as AssembledShot[];
  const ranges = sheetRanges(shots, ["shot-3", "shot-0", "shot-1", "shot-0", "other"], {
    startUs: 505000,
    endUs: 1520000,
  });
  expect(ranges.selection.map((x) => x.number)).toEqual([1, 2, 4]);
  expect(ranges.marks.map((x) => [x.number, x.start, x.end])).toEqual([
    [1, 505000, 510000],
    [2, 510000, 1035000],
    [3, 1035000, 1520000],
  ]);
  expect(sheetRanges(shots, [], {}).marks).toEqual([]);
  expect(sheetRanges(shots, [], { startUs: 1520000 }).marks.map((x) => x.number)).toEqual([4]);
  for (const fps of ["24", "25/1", "30000/1001", "24000/1001", "59.94", "1000/1"]) {
    const clock = stillClock(fps);
    for (const c of [...ranges.episode, ...ranges.marks]) {
      const first = clock.at(c.start),
        end = clock.at(c.end);
      if (end <= first) {
        expect(() => samplePosition(c, "start", clock)).toThrow(/第 1 镜.*不足一帧/);
        continue;
      }
      for (const sample of ["start", "middle", "end"] as const) {
        const time = samplePosition(c, sample, clock);
        expect(time).toBeGreaterThanOrEqual(c.start);
        expect(time).toBeLessThan(c.end);
        expect(clock.at(time)).toBe(
          sample === "start" ? first : sample === "end" ? end - 1 : Math.floor((first + end) / 2),
        );
      }
    }
  }
});

test("宽屏、竖屏和超高清分镜图保持等格，单边至多 3840 像素，逐页最多四行", () => {
  expect(pageCount(17, 0)).toBe(2);
  expect(pageCount(5, 1)).toBe(2);
  expect(pageCount(25, 3)).toBe(3);
  expect(sheetGrid(7680, 4320, 4, 0)).toEqual({
    width: 3840,
    height: 2160,
    rows: 2,
    columns: 2,
    cellWidth: 1920,
    cellHeight: 1080,
  });
  for (const [w, h] of [
    [7680, 4320],
    [1080, 1920],
    [143, 113],
    [4000, 4000],
    [1, 1],
  ]) {
    for (let col = 0; col <= 4; col++) {
      for (let count = 1; count <= 4 * (col || 4); count++) {
        const g = sheetGrid(w, h, count, col);
        expect(g.width).toBe(g.cellWidth * g.columns);
        expect(g.height).toBe(g.cellHeight * g.rows);
        expect(Math.max(g.width, g.height)).toBeLessThanOrEqual(3840);
        expect(Math.max(g.rows, g.columns)).toBeLessThanOrEqual(4);
        expect(Math.max(g.cellHeight / h, g.cellWidth / w)).toBeLessThanOrEqual(1);
      }
    }
  }
  for (const args of [
    [0, 100, 1, 0],
    [1280, 720, 5, 1],
    [80, 80, 0, 0],
    [1920, 1080, 17, 0],
    [120, 90, 2, 5],
  ] as const)
    expect(() => sheetGrid(...args)).toThrow();
});

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const sheet = (p: Page) => p.getByRole("dialog", { name: "导出分镜图", exact: true });
const preview = (p: Page) => sheet(p).getByRole("img", { name: /分镜图预览/ });
async function open(page: Page) {
  await button(page, "其他导出格式").click();
  await page.getByRole("menuitem", { name: "分镜图 PNG" }).click();
  await expect(sheet(page)).toBeVisible();
}
async function tide(page: Page) {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
}
async function ready(page: Page, description?: string) {
  await expect(preview(page)).toBeVisible({ timeout: 16000 });
  if (description) await expect(preview(page)).toHaveAttribute("alt", "分镜图预览 · " + description);
}
async function save(page: Page, name = "导出 PNG") {
  const [download] = await Promise.all([page.waitForEvent("download"), button(page, name).click()]);
  return download;
}
async function unchanged(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    return {
      project: s.project,
      selection: s.selectedShotIds,
      marks: s.marks,
      cursor: s.playheadUs,
      history: s.undoStack.length,
    };
  });
}

test("从命令搜索逐格看图文，纯画面导出后能原样拆回，连四边像素都保留", async ({ page }, info) => {
  await tide(page);
  const initial = await unchanged(page);
  await page.keyboard.press("Control+k");
  const search = page.getByRole("dialog", { name: "命令搜索" }).getByRole("combobox");
  await search.fill("dcfjt");
  await search.press("Enter");
  await ready(page, "4 镜 · 2 行 2 列");
  const zoom = button(page, "放大分镜图");
  const size = (await zoom.boundingBox())!;
  const gap = { x: size.width / 2, y: size.height / 2 };
  await zoom.hover({ position: gap });
  await expect(zoom).toHaveCSS("cursor", "default");
  await zoom.click({ position: gap });
  await expect(zoom).toHaveAttribute("aria-expanded", "false");
  const second = zoom.getByTitle("放大第 2 镜 · 车窗倒影");
  await second.hover();
  await expect(second).toHaveCSS("cursor", "zoom-in");
  await zoom.click({ position: { x: size.width * 0.72, y: size.height * 0.34 } });
  await expect(sheet(page).getByRole("img")).toHaveAttribute("alt", /第 2 镜 · 车窗倒影/);
  await page.keyboard.press("ArrowRight");
  await expect(sheet(page).getByRole("img")).toHaveAttribute("alt", /第 3 镜/);
  await button(page, "查看下一镜").click();
  await expect(button(page, "查看下一镜")).toBeDisabled();
  await button(page, "缩回分镜图").press("Escape");
  await expect(zoom).toBeVisible();
  await button(page, "纯画面").click();
  await ready(page);
  await expect(sheet(page).locator("footer")).toContainText("2560 × 1440");
  await preview(page).evaluate(async (img) => {
    const source = await createImageBitmap(img as HTMLImageElement);
    (window as any).sheetPixels = source;
  });
  const download = await save(page);
  expect(download.suggestedFilename()).toBe("晚潮-分镜图-纯画面.png");
  await expect(sheet(page)).toHaveCount(0);
  expect(await unchanged(page)).toEqual(initial);
  const file = info.outputPath(download.suggestedFilename());
  await download.saveAs(file);
  await page.evaluate(async () => {
    const { blankProject, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().loadProject(blankProject(), null);
  });
  await button(page, "工程管理").click();
  await page
    .getByRole("dialog", { name: "工程管理" })
    .getByRole("button", { name: "拆分分镜图", exact: true })
    .click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    button(page, "选择分镜图").click(),
  ]);
  await chooser.setFiles(file);
  await button(page, "加入 4 格").click();
  await expect(page.getByRole("dialog", { name: "拆分分镜图" })).toHaveCount(0);
  const results = await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const { getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const source: ImageBitmap = (window as any).sheetPixels;
    const shots = assembleEpisode(useWorkbenchStore.getState().project);
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const pixels = () => ctx.getImageData(0, 0, 1280, 720).data;
    const result = [];
    for (const [i, shot] of shots.entries()) {
      const img = await createImageBitmap(getBrowserBlob(shot.picture_asset.source_path));
      ctx.drawImage(source, (i % 2) * 1280, Math.floor(i / 2) * 720, 1280, 720, 0, 0, 1280, 720);
      const expected = pixels();
      ctx.clearRect(0, 0, 1280, 720);
      ctx.drawImage(img, 0, 0);
      const actual = pixels();
      result.push([img.width, img.height, actual.every((c, j) => c === expected[j])]);
      img.close();
    }
    source.close();
    return result;
  });
  expect(results).toEqual(Array(4).fill([1280, 720, true]));
});

test("带帧码原片先裁再取，标记边界只取交集，多选范围保持时间线顺序", async ({ page }, info) => {
  const video = marker(info.outputPath("numbered.mp4"));
  await tide(page);
  await page.evaluate(async (raw) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const { registerBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const state = store.getState();
    const p = structuredClone(state.project);
    const ep = p.episodes[0];
    ep.bgm_clips = [];
    ep.cuts = [];
    Object.assign(p.settings, { width: 160, height: 90 });
    const file = new File([Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))], "帧码.mp4", {
      type: "video/mp4",
    });
    const asset = p.assets[0];
    p.assets = [asset];
    Object.assign(asset, {
      source_path: registerBrowserBlob(file),
      file_name: file.name,
      thumbnail_path: null,
      kind: "video",
      width: 160,
      height: 90,
      has_audio: false,
      duration_us: 2000000,
    });
    const shots = ep.scenes[0].shots;
    for (const [i, shot] of shots.entries()) {
      const take = shot.picture_takes[0];
      shot.picture_takes = [take];
      shot.active_picture_id = take.id;
      Object.assign(take, {
        asset_id: asset.id,
        trim_in_us: i * 400000,
        trim_out_us: (i + 1) * 400000,
      });
    }
    state.loadProject(p, null);
    store.setState({
      selectedShotIds: [shots[2].id, shots[0].id],
      marks: { startUs: 560000, endUs: 920000 },
    });
  }, video);
  const before = await unchanged(page);
  await open(page);
  const scope = sheet(page).getByRole("combobox", { name: "范围", exact: true });
  await expect(scope).toHaveValue("selection");
  await button(page, "纯画面").click();
  await ready(page, "2 镜 · 1 行 2 列");
  const verify = async (expected: number[]) => {
    const pixel = await readStill(await save(page), 320, 90);
    expect([0, 160].map((x) => codeAt((i) => pixel(x + 8 + i * 16, 45)[0]))).toEqual(expected);
  };
  await verify([5, 25]);
  for (const [sample, expected] of [
    ["start", [14, 20]],
    ["end", [19, 22]],
  ] as const) {
    await open(page);
    await scope.selectOption("marks");
    await sheet(page).getByRole("combobox", { name: "每镜取帧", exact: true }).selectOption(sample);
    await button(page, "纯画面").click();
    await ready(page, "2 镜 · 1 行 2 列");
    await verify([...expected]);
  }
  expect(await unchanged(page)).toEqual(before);
  expect(await page.locator("[data-frame-decoder]").count()).toBe(0);
});

test("改变列数时保留当前页首镜，少于一行会填黑，末张保存后仍可继续翻页", async ({ page }) => {
  await tide(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    Object.assign(p.settings, { width: 160, height: 90 });
    store.getState().loadProject(p, null);
    const first = assembleEpisode(p)[0].shot_id;
    for (let i = 0; i < 13; i++) store.getState().duplicateShot(first);
    store.setState({ selectedShotIds: [first] });
  });
  await open(page);
  await button(page, "纯画面").click();
  await expect(sheet(page)).toContainText("第 1 / 2 张");
  await button(page, "下一张分镜图").click();
  await ready(page, "1 镜 · 1 行 1 列");
  const cols = sheet(page).getByRole("combobox", { name: "列数", exact: true });
  await cols.selectOption("3");
  await expect(sheet(page)).toContainText("第 2 / 2 张");
  await ready(page, "5 镜 · 2 行 3 列");
  await expect(sheet(page)).toContainText("末尾 1 格为黑场");
  const zoom = button(page, "放大分镜图");
  const preview = await sheet(page).getByRole("img").boundingBox();
  await page.mouse.click(preview!.x + (preview!.width * 5) / 6, preview!.y + preview!.height * 0.75);
  await expect(zoom).toHaveAttribute("aria-expanded", "false");
  await zoom.press("Enter");
  await expect(button(page, "缩回分镜图")).toHaveCSS("cursor", "zoom-out");
  await page.keyboard.press("End");
  await expect(sheet(page).getByRole("img")).toHaveAttribute("alt", /第 17 镜/);
  await page.keyboard.press("Escape");
  const png = await save(page, "导出本张");
  expect(png.suggestedFilename()).toBe("晚潮-分镜图-纯画面-02.png");
  const pixel = await readStill(png, 480, 180);
  expect(pixel(400, 135)).toEqual([0, 0, 0]);
  expect(pixel(240, 135)).not.toEqual([0, 0, 0]);
  await expect(sheet(page)).toContainText("已请求下载第 2 张");
  await cols.selectOption("1");
  await expect(sheet(page)).toContainText("第 4 / 5 张");
  await expect(sheet(page)).not.toContainText("已请求下载");
  await page.setViewportSize({ width: 320, height: 570 });
  await ready(page, "4 镜 · 4 行 1 列");
  expect(await sheet(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await button(page, "返回剪辑").click();
  await expect(sheet(page)).toHaveCount(0);
});

test("缺原片和空镜能准确定位，工程在预览时更换就停止旧图导出", async ({ page }) => {
  await tide(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    Object.assign(p.settings, { width: 320, height: 180 });
    const shots = p.episodes[0].scenes[0].shots;
    const take = shots[1].picture_takes.find((t) => t.id === shots[1].active_picture_id);
    p.assets.find((a) => a.id === take.asset_id).source_path = "offline://missing";
    shots[2].picture_takes = [];
    shots[2].active_picture_id = null;
    store.getState().loadProject(p, null);
  });
  await open(page);
  await expect(sheet(page).getByRole("alert")).toContainText("第 2 镜「车窗倒影」缺少原片");
  await expect(button(page, "导出 PNG")).toBeDisabled();
  await button(page, "定位镜头").click();
  await expect(sheet(page)).toHaveCount(0);
  expect((await unchanged(page)).cursor).toBe(4000000);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.setState({ marks: { startUs: 10000000 } });
  });
  await open(page);
  await expect(sheet(page).getByRole("combobox", { name: "范围", exact: true })).toHaveValue("marks");
  await expect(sheet(page).getByRole("alert")).toContainText("第 3 镜「倒映」还没有选用画面");
  await button(page, "定位镜头").click();
  expect((await unchanged(page)).cursor).toBe(10000000);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.setState({ marks: { endUs: 4000000 } });
  });
  await open(page);
  await ready(page, "1 镜 · 1 行 1 列");
  await expect(sheet(page).locator("footer")).toContainText("716 × 560");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().loadProject(blankProject(), null);
  });
  await expect(button(page, "导出 PNG").and(page.locator(":enabled"))).toHaveCount(0);
  await expect(preview(page)).toHaveCount(0);
});

async function nativeSheet(page: Page, hold = false) {
  await macDesktop(page);
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名工程");
  await page.evaluate(async (hold) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = await (await fetch("/samples/late-tide/project.vedia.json")).json();
    p.name = "海岸/第一集";
    p.episodes[0].bgm_clips = [];
    Object.assign(p.settings, { width: 320, height: 180 });
    for (const a of p.assets) {
      a.source_path = "/素材/" + a.file_name;
      a.thumbnail_path = null;
    }
    const w = window as any;
    const host = (w.sheetHost = {
      hold,
      jobs: [] as any[],
      pending: new Map<string, () => void>(),
      cancelled: [] as string[],
      saved: [] as any[],
      peak: 0,
      mode: "",
    });
    const bridge = w.__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    bridge.convertFileSrc = (path: string) => "/samples/late-tide/media/" + path.split("/").pop();
    bridge.invoke = async (name: string, args: any) => {
      if (name === "render_storyboard") {
        const { columns, cellWidth, cellHeight, positionsUs, jobId } = args;
        host.jobs.push({
          jobId,
          positionsUs,
          columns,
          cellWidth,
          cellHeight,
          first: args.project.assets[0].source_path,
        });
        if (host.hold)
          await new Promise<void>((_, reject) => {
            host.pending.set(jobId, () => reject(Error("已取消")));
            host.peak = Math.max(host.peak, host.pending.size);
          });
        const canvas = document.createElement("canvas");
        canvas.width = columns * cellWidth;
        canvas.height = Math.ceil(positionsUs.length / columns) * cellHeight;
        const b = await new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!)));
        if (host.mode === "broken") throw { message: "第 2 格 · 第 1 场第 3 镜 · 原片已移动" };
        if (host.mode === "bad") return new ArrayBuffer(24);
        return b.arrayBuffer();
      }
      if (name === "cancel_storyboard") {
        host.cancelled.push(args.jobId);
        host.pending.get(args.jobId)?.();
        host.pending.delete(args.jobId);
        return;
      }
      if (name === "save_storyboard") {
        if (!(args instanceof Uint8Array)) throw Error("二进制保存参数错误");
        const view = new DataView(args.buffer, args.byteOffset, args.byteLength);
        const end = 2 + view.getUint16(0);
        host.saved.push({
          name: new TextDecoder().decode(args.subarray(2, end)),
          magic: view.getUint32(end),
          size: [view.getUint32(end + 16), view.getUint32(end + 20)],
        });
        if (host.saved.length === 1) return null;
        if (host.saved.length === 2) throw { message: "同名文件已存在" };
        return "/图片/海岸.png";
      }
      return invoke(name, args);
    };
    store.getState().loadProject(p, null);
  }, hold);
}
const jobs = (page: Page) =>
  page.evaluate(() => {
    const { jobs, cancelled, peak, saved } = (window as any).sheetHost;
    return { jobs, cancelled, peak, saved };
  });

test("桌面只请求一次原片网格，切换样式复用，原生保存对话框取消及重名都保留预览", async ({ page }) => {
  await nativeSheet(page);
  const initial = await unchanged(page);
  await open(page);
  await ready(page);
  await button(page, "纯画面").click();
  await ready(page);
  await button(page, "图文").click();
  await ready(page);
  const result = await jobs(page);
  expect(result.jobs).toHaveLength(1);
  expect(result.jobs[0]).toMatchObject({
    positionsUs: [2000000, 7000000, 11000000, 14000000],
    columns: 2,
    cellWidth: 320,
    cellHeight: 180,
    first: "/素材/still1.png",
  });
  await button(page, "导出 PNG").click();
  await ready(page);
  await button(page, "纯画面").click();
  await ready(page);
  await button(page, "导出 PNG").click();
  await expect(sheet(page).getByRole("alert")).toContainText("同名文件已存在");
  await button(page, "导出 PNG").click();
  await expect(sheet(page)).toHaveCount(0);
  const plain = { name: "海岸_第一集-分镜图-纯画面.png", magic: 0x89504e47, size: [640, 360] };
  expect((await jobs(page)).saved).toEqual([
    { ...plain, name: "海岸_第一集-分镜图.png", size: [1378, 1012] },
    plain,
    plain,
  ]);
  expect((await jobs(page)).jobs).toHaveLength(1);
  expect(await unchanged(page)).toEqual(initial);
});

test("切换范围和关闭窗口会按任务取消，坏图不能保存，重试不泄漏旧任务", async ({ page }) => {
  await nativeSheet(page, true);
  await open(page);
  const count = async () => (await jobs(page)).jobs.length;
  await expect.poll(count).toBe(1);
  await sheet(page).getByRole("combobox", { name: "范围", exact: true }).selectOption("selection");
  await expect.poll(count).toBe(2);
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  const pending = await jobs(page);
  expect(pending.peak).toBe(1);
  expect(new Set(pending.jobs.map((j) => j.jobId)).size).toBe(2);
  expect(pending.cancelled).toEqual(pending.jobs.map((j) => j.jobId));
  await page.evaluate(() => {
    Object.assign((window as any).sheetHost, { hold: false, mode: "bad" });
  });
  await open(page);
  await expect(sheet(page).getByRole("alert")).toContainText("分镜图尺寸不正确");
  await expect(button(page, "导出 PNG")).toBeDisabled();
  await page.evaluate(() => {
    (window as any).sheetHost.mode = "";
  });
  await button(page, "重试").click();
  await ready(page);
  expect(await count()).toBe(4);
  expect((await jobs(page)).saved).toEqual([]);
});

test("原生异常指出的是页内格数，定位时还原为整集中的原始镜号", async ({ page }) => {
  await nativeSheet(page);
  await page.evaluate(async () => {
    (window as any).sheetHost.mode = "broken";
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const shots = assembleEpisode(store.getState().project);
    store.setState({ selectedShotIds: [shots[2].shot_id, shots[0].shot_id] });
  });
  await open(page);
  await expect(sheet(page).getByRole("alert")).toContainText("第 3 镜「倒映」取帧失败。原片已移动");
  await button(page, "定位镜头").click();
  expect((await unchanged(page)).cursor).toBe(10000000);
});
