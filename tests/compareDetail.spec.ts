import { test, expect, type Page } from "@playwright/test";

const dialog = (page: Page) => page.getByRole("dialog", { name: "版本对照" });
const stage = (page: Page) => dialog(page).getByRole("group", { name: "对照画面" });
const button = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true });
const zoom = (page: Page) => dialog(page).getByLabel("对照缩放");
const bar = (page: Page) => dialog(page).getByLabel("分屏位置");
const snapshot = (page: Page) =>
  page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    return [s.project, s.selectedShotIds, s.playheadUs, s.undoStack.length, s.isPlaying];
  });
const matrix = (page: Page) =>
  stage(page)
    .locator("img, video")
    .evaluateAll((media) =>
      media.map((el) => {
        const { a, d, e, f } = new DOMMatrix(getComputedStyle(el).transform);
        return [a, d, Math.round(e), Math.round(f)];
      }),
    );
const open = async (page: Page, video = false) => {
  await page.goto(video ? "/?example" : "/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue(video ? "末班车" : "晚潮");
  const state = await snapshot(page);
  if ((page.viewportSize()?.width ?? 1100) < 720)
    await page.getByRole("button", { name: "检查器", exact: true }).click();
  await page
    .getByTitle(/^与当前版本对照 /)
    .first()
    .click();
  await expect(dialog(page).getByLabel("对照帧")).toBeFocused();
  return state;
};
async function drag(page: Page, x: number, dx: number, dy: number) {
  const r = (await stage(page).boundingBox())!;
  const startX = r.x + x * r.width,
    startY = r.y + 0.44 * r.height;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 });
  await page.mouse.up();
}

test("A 和 B 单看一侧，再按恢复分屏线与当前帧，两台播放器保持挂载", async ({ page }) => {
  const state = await open(page, true);
  const scrub = dialog(page).getByLabel("对照帧");
  await scrub.press("Shift+ArrowRight");
  const media = stage(page).locator("video");
  const handles = await media.elementHandles();
  expect(handles).toHaveLength(2);
  await expect
    .poll(() =>
      media.evaluateAll((nodes: HTMLVideoElement[]) =>
        nodes.map((v) => v.readyState >= 2 && !v.seeking),
      ),
    )
    .toEqual([true, true]);
  const times = () =>
    media.evaluateAll((nodes: HTMLVideoElement[]) =>
      nodes.map((v) => Math.round(v.currentTime * 1000)),
    );
  const initial = await times();
  await bar(page).press("ArrowRight");
  await expect(bar(page)).toHaveValue("51");
  await bar(page).press("a");
  await expect(stage(page)).toHaveAttribute("data-solo", "a");
  await expect(scrub).toBeFocused();
  await expect(stage(page).locator('[data-side="b"]')).toHaveCSS("opacity", "0");
  await expect(bar(page)).toHaveCount(0);
  await page.keyboard.press("b");
  await expect(stage(page)).toHaveAttribute("data-solo", "b");
  await expect(stage(page).locator('[data-side="a"]')).toHaveCSS("opacity", "0");
  await page.keyboard.press("b");
  await expect(bar(page)).toHaveValue("51");
  await expect(scrub).toHaveValue("10");
  expect(await times()).toEqual(initial);
  await button(page, "并排").click();
  await button(page, "单独查看当前画面").click();
  await expect(button(page, "单独查看当前画面")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("a");
  await expect(button(page, "并排")).toHaveAttribute("aria-pressed", "true");
  for (const v of handles) expect(await v.evaluate((el) => el.isConnected)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await snapshot(page)).toEqual(state);
});

test("放大后拖画面同步平移，拖分屏线独立裁看，左右键和 0 复位不改变版本", async ({ page }) => {
  const state = await open(page);
  await zoom(page).selectOption("4");
  await expect(stage(page)).toHaveAttribute("data-scale", "4");
  await drag(page, 0.25, 82, -37);
  await expect
    .poll(() => matrix(page))
    .toEqual([
      [4, 4, 82, -37],
      [4, 4, 82, -37],
    ]);
  await expect(bar(page)).toHaveValue("50");
  await stage(page).press("ArrowLeft");
  const moved = await matrix(page);
  expect(moved).toEqual([
    [4, 4, 106, -37],
    [4, 4, 106, -37],
  ]);
  await drag(page, 0.5, 120, 0);
  expect(Number(await bar(page).inputValue())).toBeGreaterThan(55);
  expect(await matrix(page)).toEqual(moved);
  await button(page, "并排").click();
  await stage(page).press("0");
  await expect(zoom(page)).toHaveValue("1");
  await expect
    .poll(() => matrix(page))
    .toEqual([
      [1, 1, 0, 0],
      [1, 1, 0, 0],
    ]);
  await dialog(page).getByLabel("对照帧").press("=");
  await expect(zoom(page)).toHaveValue("2");
  await drag(page, 0.8, -120, 0);
  const shifts = await matrix(page);
  expect(shifts[0]).toEqual(shifts[1]);
  expect(shifts[0][2]).toBeLessThan(0);
  await stage(page).dblclick();
  await expect(zoom(page)).toHaveValue("1");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await snapshot(page)).toEqual(state);
});

test("窄窗口照样能在两版之间切换，切换候选和确认选用只新增一次历史", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 580 });
  const state = await open(page);
  await zoom(page).selectOption("8");
  await button(page, "单独查看候选画面").click();
  await expect(stage(page)).toHaveAttribute("data-solo", "b");
  await expect(button(page, "单独查看候选画面")).toHaveAttribute("aria-pressed", "true");
  expect(await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dialog(page)
    .getByRole("button", { name: /^选用 / })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  const after = await snapshot(page);
  expect(after[3]).toBe(state[3] + 1);
  const inspector = page.getByRole("button", { name: "收起检查器" });
  if (await inspector.isVisible()) await inspector.click();
  await page.keyboard.press("Control+z");
  expect(await snapshot(page)).toEqual(state);
});
