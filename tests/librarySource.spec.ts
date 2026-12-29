import { expect, test, type Page } from "@playwright/test";
import { sourceGrid, trimFrameLimits, validTrim } from "../src/lib/source";
import { openEpisode } from "./episode";

test("裁剪手柄在非整数帧率下保留对侧非整帧边界，允许的最后一帧至少保留 100 毫秒", () => {
  for (const fps of ["25", "24000/1001", "30000/1001", "60000/1001"]) {
    const duration = 3_001_007;
    const grid = sourceGrid(duration, fps);
    for (const [start, end] of [
      [0, duration],
      [1_123_456, 1_223_457],
      [400_000, 2_500_025],
      [2_901_007, duration],
    ]) {
      const { firstEnd, lastStart } = trimFrameLimits(grid, start, end);
      expect(validTrim(grid.at(lastStart), end, duration)).toBe(true);
      expect(validTrim(start, grid.at(firstEnd), duration)).toBe(true);
      expect(validTrim(grid.at(lastStart + 1), end, duration)).toBe(false);
      expect(validTrim(start, grid.at(firstEnd - 1), duration)).toBe(false);
    }
  }
});

const state = (page: Page) =>
  page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const shot = s.project.episodes[0].scenes[0].shots[0];
    return {
      history: s.undoStack.length,
      active: shot.active_picture_id,
      playhead: s.playheadUs,
      marks: s.marks,
      first: shot.picture_takes[0],
    };
  });

test("裁剪手柄支持十帧步进和拖动，Esc 先撤回拖动，再退出源监视器恢复焦点", async ({ page }) => {
  await openEpisode(page);
  const original = await state(page);
  const choice = page.getByRole("button", { name: /^选用 v1 ·/ }).first();
  await choice.press("Space");
  const dialog = page.getByRole("dialog", { name: "源监视器" });
  const start = dialog.getByRole("slider", { name: "调整入点" });
  const end = dialog.getByRole("slider", { name: "调整出点" });
  await start.press("Shift+ArrowRight");
  await end.press("Shift+ArrowLeft");
  await expect(start).toHaveAttribute("aria-valuetext", "00:00.400");
  await expect(end).toHaveAttribute("aria-valuetext", "00:02.600");
  await end.press("Home");
  await expect(end).toHaveAttribute("aria-valuetext", "00:00.520");
  await end.press("End");
  await expect(end).toHaveAttribute("aria-valuetext", "00:03.000");
  const r = (await start.boundingBox())!;
  const track = (await dialog.getByLabel("源片帧").boundingBox())!;
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2 + track.width / 3, r.y + r.height / 2, { steps: 12 });
  await expect(start).toHaveAttribute("aria-valuetext", "00:01.400");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect(start).toHaveAttribute("aria-valuetext", "00:00.400");
  await page.keyboard.press("Shift+o");
  await expect(dialog.getByLabel("源片时间")).toHaveText("00:02.960");
  await page.keyboard.press("Escape");
  await expect(choice).toBeFocused();
  expect(await state(page)).toEqual(original);
});

test("源监视器播放到出点暂停在末帧，循环和局部标记独立于节目", async ({ page }) => {
  await openEpisode(page);
  const before = await state(page);
  await page.getByLabel("打开 v1 源监视器").click();
  const dialog = page.getByRole("dialog", { name: "源监视器" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("o");
  await page.keyboard.press("Space");
  await expect(dialog.getByLabel("暂停源片")).toBeVisible();
  await expect(dialog.getByLabel("播放源片")).toBeVisible();
  await expect(dialog.getByLabel("源片时间")).toHaveText("00:00.400");
  await dialog.getByLabel("循环源片区间").click();
  await dialog.getByLabel("播放源片").click();
  const video = dialog.locator("video");
  await expect
    .poll(() => video.evaluate((el) => !el.paused && el.currentTime > 0 && el.currentTime < 0.4))
    .toBe(true);
  await page.keyboard.press("Space");
  await expect(dialog.getByLabel("播放源片")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await state(page)).toEqual(before);
});

test("同镜切换第三个候选，两个静音视频按各自入点对齐、暂停逐帧、确认后可撤销", async ({ page }) => {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    const takes = p.episodes[0].scenes[0].shots[0].picture_takes;
    takes[0].trim_in_us = 200_000;
    takes[1].trim_in_us = 400_000;
    takes.push({ ...takes[0], id: "third", label: "v3", trim_in_us: 800_000, trim_out_us: 2_200_000 });
    store.getState().loadProject(p, null);
  });
  const before = await state(page);
  await page.getByTitle("与当前版本对照 v1").click();
  const dialog = page.getByRole("dialog", { name: "版本对照" });
  const times = () =>
    dialog.locator("video").evaluateAll((els) => els.map((el) => Math.round(el.currentTime * 1000)));
  await dialog.getByLabel("对照帧").press("Shift+ArrowRight");
  await expect.poll(times).toEqual([800, 600]);
  await dialog.getByLabel("分屏位置").press("ArrowRight");
  await expect(dialog.getByLabel("分屏位置")).toHaveValue("51");
  await dialog.getByRole("button", { name: "并排", exact: true }).click();
  await expect(dialog.getByLabel("分屏位置")).toHaveCount(0);
  await dialog.getByLabel("候选版本").selectOption("third");
  await expect.poll(times).toEqual([800, 1200]);
  await dialog.getByLabel("播放对照").click();
  await expect
    .poll(() =>
      dialog
        .locator("video")
        .evaluateAll(
          (els) =>
            els.length === 2 && els.every((el) => el.muted && !el.paused) && els[0].currentTime > 0.88,
        ),
    )
    .toBe(true);
  await page.keyboard.press("Space");
  await expect(dialog.getByLabel("播放对照")).toBeVisible();
  await expect
    .poll(async () => {
      const [a, b] = await times();
      return b - a;
    })
    .toBe(400);
  await page.keyboard.press("End");
  await expect.poll(times).toEqual([1760, 2160]);
  await page.keyboard.press("[");
  await expect(dialog.getByRole("button", { name: "选用 v1" })).toBeVisible();
  await page.keyboard.press("]");
  expect(await state(page)).toEqual(before);
  await dialog.getByRole("button", { name: "选用 v3" }).click();
  expect(await state(page)).toMatchObject({ active: "third", history: before.history + 1 });
  await page.keyboard.press("Control+z");
  expect(await state(page)).toEqual(before);
});

test("轻量预览和切回原片保留本地裁剪草稿与停帧，确认前不写历史", async ({ page }) => {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    const take = p.episodes[0].scenes[0].shots[0].picture_takes[0];
    const asset = p.assets.find((a) => a.id === take.asset_id)!;
    const original = asset.source_path;
    const proxy = URL.createObjectURL(await (await fetch(original)).blob());
    asset.source_path = "/本地/镜头.webm";
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        convertFileSrc: (path: string) => (path.startsWith("/预览/") ? proxy : original),
        invoke: async (cmd: string, args: { path?: string }) =>
          cmd === "prepare_preview_proxy_cmd"
            ? { source_path: args.path, preview_path: "/预览/镜头.webm" }
            : undefined,
      },
    });
    store.getState().loadProject(p, null);
  });
  const before = await state(page);
  await page.getByLabel("打开 v1 源监视器").click();
  const dialog = page.getByRole("dialog", { name: "源监视器" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("i");
  const video = dialog.locator("video");
  const src = await video.getAttribute("src");
  await dialog.getByLabel("生成轻量预览").click();
  await expect(dialog.getByLabel("切回原片")).toBeVisible();
  await expect(video).not.toHaveAttribute("src", src!);
  await expect.poll(() => video.evaluate((el) => el.currentTime)).toBe(0.4);
  await dialog.getByLabel("切回原片").click();
  await expect(video).toHaveAttribute("src", src!);
  await expect.poll(() => video.evaluate((el) => el.currentTime)).toBe(0.4);
  await expect(dialog.getByTitle("跳到入点")).toHaveText("00:00.400");
  await page.keyboard.press("Escape");
  expect(await state(page)).toEqual(before);
});
