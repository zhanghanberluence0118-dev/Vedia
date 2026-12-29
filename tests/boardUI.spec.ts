import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: "拆分分镜图" });
const first = "public/samples/late-tide/media/still1.png";
async function open(page: Page, example = false) {
  page.on("filechooser", () => {});
  await page.goto(example ? "/?example=late-tide" : "/");
  if (example) await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  else {
    await page.evaluate(async () => {
      const { blankProject, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      useWorkbenchStore.getState().loadProject(blankProject(), null);
    });
  }
  await button(page, "工程管理").click();
  await page
    .getByRole("dialog", { name: "工程管理" })
    .getByRole("button", { name: "拆分分镜图", exact: true })
    .click();
  await expect(dialog(page)).toBeVisible();
}
async function choose(page: Page) {
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    button(page, "选择分镜图").click(),
  ]);
  await picker.setFiles(first);
  await expect(button(page, "加入 4 格")).toBeEnabled();
}
async function read(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const { getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const s = useWorkbenchStore.getState();
    return {
      files: s.project.assets.map((a) => [
        a.file_name,
        a.width,
        a.height,
        a.duration_us,
        !!getBrowserBlob(a.source_path),
      ]),
      selected: s.selectedShotId,
      clips: assembleEpisode(s.project).length,
      history: s.undoStack.length,
      redo: s.redoStack.length,
      duration: assembleEpisode(s.project).map((c) => c.duration_us),
      scene: s.project.episodes[0].scenes[0].title,
      takes: s.project.episodes[0].scenes[0].shots.map((shot) => [
        shot.active_picture_id,
        shot.picture_takes.length,
      ]),
    };
  });
}

test("按键跳格、阅读顺序、整批撤销、重做及工程包重开仍可编辑", async ({ page }, info) => {
  await open(page);
  await choose(page);
  const firstTile = button(page, "第 1 格");
  await firstTile.focus();
  await page.keyboard.press("ArrowRight");
  await expect(button(page, "第 2 格")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(button(page, "第 2 格")).toHaveAttribute("aria-pressed", "false");
  await dialog(page).getByLabel("阅读顺序").selectOption("reverse");
  await dialog(page).getByLabel("场次名称").fill("归航");
  await dialog(page).getByLabel("每格时长").fill("1.6");
  await expect(dialog(page)).toContainText("每格 40 帧");
  await button(page, "加入 3 格").click();
  await expect(dialog(page)).toHaveCount(0);
  const after = await read(page);
  expect(after).toMatchObject({
    clips: 3,
    scene: "归航",
    history: 1,
    duration: [1600000, 1600000, 1600000],
  });
  expect(after.files).toEqual(
    ["01", "04", "03"].map((i) => ["归航-" + i + ".png", 418, 235, 1600000, true]),
  );
  await page.keyboard.press("Control+z");
  expect(await read(page)).toMatchObject({ clips: 1, files: [], history: 0, redo: 1 });
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => read(page)).toEqual(after);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.keyboard.press("Control+s"),
  ]);
  const file = info.outputPath("frames.vedia.zip");
  await download.saveAs(file);
  await button(page, "已收到文件").click();
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.keyboard.press("Control+o"),
  ]);
  await picker.setFiles(file);
  await expect
    .poll(() => read(page))
    .toMatchObject({ files: after.files, history: 0, scene: "归航", clips: 3 });
});

test("在窄窗口把静帧作为不同版本依次放入已有镜头，不覆盖选片或改变时间线", async ({ page }) => {
  await open(page, true);
  await choose(page);
  const before = await read(page);
  await page.setViewportSize({ width: 340, height: 604 });
  const panel = dialog(page);
  expect(await panel.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  await panel.getByLabel("加入方式").selectOption("following");
  await panel.getByLabel("列数", { exact: true }).fill("3");
  await expect(panel.getByRole("alert")).toContainText("只有 4 镜");
  await expect(button(page, "加入 6 格")).toBeDisabled();
  await panel.getByLabel("列数", { exact: true }).fill("2");
  await panel.getByLabel("间距", { exact: true }).fill("10");
  await panel.getByLabel("外边距", { exact: true }).fill("3");
  await button(page, "加入 4 格").click();
  await expect(panel).toHaveCount(0);
  const after = await read(page);
  expect(after.takes).toEqual(before.takes.map(([id, n]) => [id, n + 1]));
  expect(after.duration).toEqual(before.duration);
  expect(after.files.slice(-4).map((parts) => parts.slice(1))).toEqual(
    before.duration.map((us) => [410, 227, us, true]),
  );
  await page.keyboard.press("Control+z");
  await expect.poll(() => read(page)).toEqual({ ...before, redo: 1 });
});

test("取消尚未完成的图像编码会保留预览，改选后支持重试", async ({ page }) => {
  await open(page);
  await choose(page);
  const before = await read(page);
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      HTMLCanvasElement.prototype.toBlob = original;
      (window as any).resumeBoard = () => original.apply(this, args);
    };
  });
  await button(page, "加入 4 格").click();
  await page.waitForFunction(() => !!(window as any).resumeBoard);
  await button(page, "停止").click();
  await page.evaluate(() => (window as any).resumeBoard());
  await expect(button(page, "加入 4 格")).toBeEnabled();
  expect(await read(page)).toEqual(before);
  await dialog(page).getByLabel("加入方式").selectOption("versions");
  await button(page, "加入 4 格").click();
  await expect(dialog(page)).toHaveCount(0);
  const after = await read(page);
  expect(after.clips).toBe(1);
  expect(after.takes[0][1]).toBe(4);
  expect(after.takes[0][0]).toBeTruthy();
  expect(after.history).toBe(1);
});
