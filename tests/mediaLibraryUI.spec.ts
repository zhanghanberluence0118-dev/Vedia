import { expect, test, type Page } from "@playwright/test";

async function load(page: Page, train = false) {
  await page.goto(train ? "/?example=last-train" : "/?example=late-tide");
  await expect(page.getByRole("textbox", { name: "工程名称" })).toHaveValue(train ? "末班车" : "晚潮");
}
async function open(page: Page) {
  await page.getByRole("button", { name: "工程管理", exact: true }).click();
  await page.getByRole("button", { name: "素材管理", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "素材管理" });
  await expect(panel).toBeVisible();
  return panel;
}
async function state(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    const ep = s.project.episodes[0];
    const shots = ep.scenes.flatMap((sc) => sc.shots);
    return {
      assets: s.project.assets.map((a) => a.file_name),
      selected: s.selectedShotIds,
      pictures: shots.map((shot) => shot.picture_takes.map((t) => t.asset_id)),
      active: shots.map((shot) => shot.active_picture_id),
      voices: shots.map((shot) => shot.voice_takes.map((t) => t.asset_id)),
      music: ep.bgm_clips.map((t) => t.asset_id),
      history: s.undoStack.length,
      head: s.playheadUs,
    };
  });
}
test("网格方向键按行切换，空格核对原图，组合搜索、列表偏好和镜头定位保持一致", async ({ page }) => {
  await load(page);
  const panel = await open(page);
  const list = panel.getByRole("listbox", { name: "素材列表" });
  const active = list.getByRole("option", { selected: true });
  await panel.getByRole("button", { name: "网格视图" }).click();
  await active.focus();
  await active.press("ArrowDown");
  await expect(active).toContainText("still4.png");
  await active.press("ArrowLeft");
  await expect(active).toContainText("still3.png");
  await active.press("Space");
  const full = page.getByRole("dialog", { name: "原图预览" });
  await expect(full).toContainText("still3.png");
  await expect
    .poll(() => full.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(500);
  await page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "列表视图" }).click();
  await page.keyboard.press("Control+f");
  const search = panel.getByLabel("搜索素材");
  await expect(search).toBeFocused();
  await search.fill("海边  sTiLL４");
  await expect(list.getByRole("option")).toHaveCount(1);
  await expect(active).toContainText("still4.png");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await search.fill("still4");
  await search.press("Enter");
  await expect(active).toBeFocused();
  await panel.getByRole("button", { name: "定位镜头" }).click();
  await expect(panel).toHaveCount(0);
  expect((await state(page)).head).toBe(12_000_000);
  await open(page);
  await expect(panel.getByRole("button", { name: "列表视图" })).toHaveAttribute("aria-pressed", "true");
});

test("复用同一张图到多镜会跳过重复，也可试听并复用音频，材料、选片、撤销都可核查", async ({ page }) => {
  await load(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    const ids = s.project.episodes[0].scenes.flatMap((sc) => sc.shots.map((t) => t.id)).slice(0, 3);
    s.setSelectedShots(ids, ids[0], ids[0]);
    s.setPlayheadUs(2_320_000);
  });
  const before = await state(page);
  const panel = await open(page);
  const list = panel.getByRole("listbox");
  await list.getByRole("option", { name: /still1.png/ }).click();
  await expect(panel.getByText(/跳过 1 镜/)).toBeVisible();
  await panel.getByRole("button", { name: "加入画面 · 2 镜" }).click();
  await expect(panel).toHaveCount(0);
  const after = await state(page);
  expect(after.history).toBe(before.history + 1);
  expect(after.active).toEqual(before.active);
  expect(after.head).toBe(before.head);
  expect(after.assets).toEqual(before.assets);
  expect(after.selected).toEqual(before.selected);
  expect(after.pictures.map((items) => items.length)).toEqual([3, 2, 3, 2]);
  expect(after.pictures[0][2]).toBe(after.pictures[1][0]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => state(page)).toEqual(before);
  await open(page);
  await panel.getByLabel("筛选素材").selectOption("audio");
  await panel.getByRole("button", { name: "试听音频" }).click();
  await expect(panel.getByRole("button", { name: "暂停素材" })).toBeVisible();
  await expect
    .poll(() => panel.locator("audio").evaluate((el: HTMLAudioElement) => el.currentTime))
    .toBeGreaterThan(0);
  const previous = await panel.locator("audio").elementHandle();
  await list.getByRole("option").last().click();
  await expect
    .poll(() => previous!.evaluate((el: HTMLAudioElement) => [el.paused, el.hasAttribute("src")]))
    .toEqual([true, false]);
  await panel.getByRole("button", { name: "加入配音 · 3 镜" }).click();
  await expect(panel).toHaveCount(0);
  const voice = await state(page);
  expect(voice.voices.map((a) => a.length)).toEqual([1, 1, 1, 0]);
  expect(voice.music).toEqual(before.music);
  expect(voice.active).toEqual(before.active);
  await page.keyboard.press("Control+z");
  await expect.poll(() => state(page)).toEqual(before);
});

test("视频按需播放，切换与关闭时释放解码器，窄窗检查和重新指定入口可达", async ({ page }) => {
  await load(page, true);
  const panel = await open(page);
  await page.setViewportSize({ width: 390, height: 670 });
  await panel.getByLabel("筛选素材").selectOption("video");
  await expect(panel.locator("video")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "重新指定" })).toBeInViewport();
  await panel.getByRole("button", { name: "预览视频" }).click();
  const video = panel.locator("video");
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0.01);
  await panel.getByRole("button", { name: "暂停素材" }).click();
  await panel.getByRole("slider", { name: "素材预览位置" }).press("Home");
  await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime)).toBeLessThan(0.1);
  const old = await video.elementHandle();
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  expect(await old!.evaluate((el: HTMLVideoElement) => [el.paused, el.hasAttribute("src")])).toEqual([
    true,
    false,
  ]);
});

test("大素材库跨页保留键盘焦点，按筛选范围确认移除，撤销后未引用记录恢复", async ({ page }) => {
  await load(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    const project = { ...s.project, assets: [...s.project.assets] };
    for (let i = 1; i <= 205; i++)
      project.assets.push({ ...project.assets[0], id: "spare-" + i, file_name: "旧片 " + i + ".png" });
    s.loadProject(project, null);
  });
  const before = await state(page);
  const panel = await open(page);
  await panel.getByRole("button", { name: "查看未引用 · 205" }).click();
  await panel.getByLabel("素材排序").selectOption("name");
  const list = panel.getByRole("listbox");
  const active = list.getByRole("option", { selected: true });
  await active.press("End");
  await expect(active).toHaveAttribute("aria-posinset", "205");
  await expect(active).toBeFocused();
  await expect(active).toBeInViewport();
  await active.press("PageUp");
  await expect(active).toHaveAttribute("aria-posinset", "105");
  await expect(active).toBeFocused();
  await active.press("Home");
  await expect(active).toHaveAttribute("aria-posinset", "1");
  await panel.getByLabel("搜索素材").fill("旧片 204");
  await expect(list.getByRole("option")).toHaveCount(1);
  await panel.getByRole("button", { name: "移除未引用 · 1", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "移除未引用素材" });
  await confirm.getByRole("button", { name: "取消" }).click();
  expect(await state(page)).toEqual(before);
  await panel.getByRole("button", { name: "移除未引用 · 1", exact: true }).click();
  await confirm.getByRole("button", { name: "确认移除" }).click();
  await expect(panel).toHaveCount(0);
  const after = await state(page);
  expect(after.assets).toEqual(before.assets.filter((name) => name !== "旧片 204.png"));
  expect(after.pictures).toEqual(before.pictures);
  await page.keyboard.press("Control+z");
  await expect.poll(() => state(page)).toEqual(before);
});
