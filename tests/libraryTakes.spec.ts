import { expect, test, type Page } from "@playwright/test";
import { openEpisode } from "./episode";

async function library(page: Page) {
  await openEpisode(page);
  const panel = page.getByRole("complementary", { name: "版本池" });
  const list = panel.getByRole("region", { name: "画面版本" });
  const choice = (label: string) =>
    list.getByRole("button", { name: new RegExp("^(当前|选用) " + label + " ·") });
  const state = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState();
      const shots = s.project.episodes[0].scenes[0].shots;
      const shot = shots[0];
      const current = shot.picture_takes.find((take) => take.id === shot.active_picture_id);
      return {
        history: s.undoStack.length,
        playing: s.isPlaying,
        shots: shots.length,
        current: current?.label,
        start: current?.trim_in_us,
        end: current?.trim_out_us,
        count: shot.picture_takes.length,
      };
    });
  await expect(choice("v2")).toHaveAttribute("aria-pressed", "true");
  return { panel, list, choice, state };
}

test("按住拖动可在减少动态效果模式下逐帧掠览，松开不选用、不播放、不写历史", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { list, choice, state } = await library(page);
  const initial = await state();
  const host = choice("v1").locator("[data-source-skim]");
  await host.hover();
  const rect = (await host.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width - 24, rect.y + rect.height / 2, { steps: 8 });
  await expect(list.locator("[data-source-skim] canvas")).toHaveCount(1);
  await expect(host).toHaveAttribute("data-time", /^00:02/);
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(list.locator("canvas")).toHaveCount(0);
  expect(await state()).toEqual(initial);
  await host.click();
  await expect(choice("v1")).toHaveAttribute("aria-pressed", "true");
  expect(await state()).toMatchObject({ history: initial.history + 1 });
});

test("浏览、对照和星标均不抢选用状态；键盘移除版本置于确认之后且可撤销", async ({ page }) => {
  const { panel, list, choice, state } = await library(page);
  const initial = await state();
  await choice("v2").press("ArrowLeft");
  await expect(choice("v1")).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await expect(page.getByRole("dialog", { name: "版本对照" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(choice("v1")).toBeFocused();
  expect(await state()).toEqual(initial);
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "版本操作" });
  await menu.getByRole("menuitem", { name: "星标候选" }).click();
  await expect(choice("v1")).toBeFocused();
  expect(await state()).toMatchObject({ history: initial.history + 1, current: "v2" });
  await panel.getByRole("button", { name: "筛选版本" }).click();
  await panel.getByLabel("版本状态").selectOption("starred");
  await expect(list.locator("[data-take-id]")).toHaveCount(1);
  await panel.getByLabel("查找版本").fill("０Ａ．ｗｅｂｍ");
  await expect(choice("v1")).toBeVisible();
  await panel.getByLabel("查找版本").fill("0b");
  await expect(list.getByText("没有匹配的版本")).toBeVisible();
  await panel.getByLabel("定位选用版本").click();
  await expect(choice("v2")).toBeVisible();
  await choice("v2").press("Delete");
  const dialog = page.getByRole("dialog", { name: "移除版本" });
  await expect(dialog).toContainText("将改用「v1」");
  await page.keyboard.press("Escape");
  await expect(choice("v2")).toBeFocused();
  await page.keyboard.press("Delete");
  await dialog.getByRole("button", { name: "确认移除" }).click();
  await expect(choice("v1")).toBeFocused();
  expect(await state()).toMatchObject({
    shots: initial.shots,
    current: "v1",
    history: initial.history + 2,
    count: 1,
  });
  await page.keyboard.press("Control+z");
  expect(await state()).toMatchObject({ shots: initial.shots, current: "v2", count: 2 });
});

test("版本名与备注一次提交，重复名字及过期工程不允许保存", async ({ page }) => {
  const { panel, choice, state } = await library(page);
  const initial = await state();
  const edit = panel.getByLabel("编辑 v1 备注");
  const dialog = page.getByRole("dialog", { name: "选片备注" });
  await edit.click();
  const note = dialog.getByLabel("版本备注");
  await expect(note).toBeFocused();
  await note.fill("留半秒给对手反应");
  await dialog.getByLabel("版本名").fill("v2");
  await expect(dialog.getByRole("button", { name: "保存备注" })).toBeDisabled();
  await dialog.getByLabel("版本名").fill("特写");
  await note.press("Control+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(choice("特写")).toBeVisible();
  expect(await state()).toMatchObject({ current: "v2", history: initial.history + 1 });
  await page.keyboard.press("Control+z");
  await expect(edit).not.toContainText("留半秒");
  await edit.click();
  await note.fill("旧工程");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().loadProject(structuredClone(store.getState().project), null);
  });
  await expect(dialog.getByRole("alert")).toContainText("已变化");
  await expect(dialog.getByRole("button", { name: "保存备注" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(edit).not.toContainText("旧工程");
});

test("单段裁剪保持项目帧网格，连续拖动只提交一次，Esc 放弃草稿", async ({ page }) => {
  const { panel, state } = await library(page);
  const initial = await state();
  const toggle = panel.getByRole("button", { name: "裁剪与音量" });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const start = panel.getByLabel("单段入点");
  const rect = (await start.boundingBox())!;
  await page.mouse.move(rect.x + 6, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.8, rect.y + rect.height / 2, { steps: 20 });
  expect(await state()).toEqual(initial);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await state()).toEqual(initial);
  await start.press("Shift+ArrowRight");
  expect(await state()).toMatchObject({ history: initial.history + 1, start: 400_000 });
  await page.mouse.move(rect.x + 30, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width, rect.y + rect.height / 2, { steps: 20 });
  await page.mouse.up();
  expect(await state()).toMatchObject({ history: initial.history + 2, start: 2_880_000 });
  await page.keyboard.press("Control+z");
  expect(await state()).toMatchObject({ start: 400_000 });
});

test("一千个候选只渲染可视区及相邻版本，网格和列表的键盘焦点可跨区移动", async ({ page }) => {
  const { panel, list, choice, state } = await library(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    const t = p.episodes[0].scenes[0].shots[0];
    t.picture_takes = Array.from({ length: 1000 }, (_, i) => ({
      ...t.picture_takes[0],
      id: "item-" + i,
      label: "候选" + (i + 1),
    }));
    t.active_picture_id = "item-999";
    store.getState().loadProject(p, null);
  });
  await expect(choice("候选1000")).toBeInViewport();
  expect(await list.locator("[data-take-id]").count()).toBeLessThan(30);
  expect(await panel.locator("*").count()).toBeLessThan(1200);
  await choice("候选1000").press("Home");
  await expect(choice("候选1")).toBeFocused();
  await expect(choice("候选1")).toBeInViewport();
  await panel.getByTitle("切换为列表").click();
  await expect(choice("候选1000")).toBeInViewport();
  await choice("候选1000").press("Home");
  await page.keyboard.press("ArrowDown");
  await expect(choice("候选2")).toBeFocused();
  await page.keyboard.press("End");
  await expect(choice("候选1000")).toBeFocused();
  expect(await state()).toMatchObject({ current: "候选1000", history: 0, count: 1000 });
});
