import { expect, test, type Page } from "@playwright/test";

async function storyboard(page: Page) {
  await page.setViewportSize({ width: 1380, height: 900 });
  await page.goto("/");
  const list = page.getByRole("region", { name: "分镜列表" });
  await expect(list).toBeVisible();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    const scene = project.episodes[0].scenes[0];
    scene.shots = Array.from({ length: 5 }, (_, i) => ({
      ...scene.shots[0],
      id: "card-" + (i + 1),
      number: i + 1,
      title: "候车 " + (i + 1),
      dialogue_text: i % 2 ? "男声" : "女声",
    }));
    store.getState().loadProject(project, null);
    store.getState().setPlayheadUs(560000);
  });
  const cards = list.locator("[data-shot-drop]");
  const card = (n: number) => list.locator(`[data-shot-drop="card-${n}"]`);
  const snapshot = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState();
      return {
        selected: s.selectedShotIds,
        primary: s.selectedShotId,
        playhead: s.playheadUs,
        titles: s.project.episodes[0].scenes[0].shots.map((shot) => shot.title),
        history: s.undoStack.length,
      };
    });
  await expect(cards).toHaveCount(5);
  return { list, cards, card, snapshot };
}

test("分镜可离散或连续多选，右键菜单和键盘移动使用同一组，播放头不随增选跳动", async ({ page }) => {
  const { list, card, cards, snapshot } = await storyboard(page);
  const original = await snapshot();
  await card(3).click({ modifiers: ["Control"] });
  expect(await snapshot()).toMatchObject({
    selected: ["card-1", "card-3"],
    primary: "card-3",
    playhead: original.playhead,
    history: 0,
  });
  await card(4).click({ modifiers: ["Shift"] });
  await list.press("Shift+ArrowDown");
  const selection = await snapshot();
  expect(selection).toMatchObject({
    selected: ["card-3", "card-4", "card-5"],
    primary: "card-5",
    playhead: original.playhead,
  });
  await card(4).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "镜头操作" });
  await expect(menu.getByRole("menuitem", { name: "下移 3 个镜头" })).toBeDisabled();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "上移 3 个镜头" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(list).toBeFocused();
  await expect(cards.nth(1)).toHaveAttribute("data-shot-drop", "card-3");
  expect(await snapshot()).toMatchObject({ history: 1, selected: selection.selected });
  await page.keyboard.press("Control+z");
  expect(await snapshot()).toEqual(selection);
  await list.press("Shift+F10");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(list).toBeFocused();
  await list.press("Delete");
  const dialog = page.getByRole("dialog", { name: "删除镜头" });
  await expect(dialog).toContainText("3 个镜头");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await snapshot()).toEqual(selection);
  await list.press("Delete");
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(cards).toHaveCount(2);
  await page.keyboard.press("Control+z");
  expect(await snapshot()).toEqual(selection);
});

test("筛选时批量命令仅作用于可见分镜，折叠场次可通过搜索和定位重新展开", async ({ page }) => {
  const { list, card, cards, snapshot } = await storyboard(page);
  const search = page.getByLabel("查找分镜");
  await search.fill("女声");
  await card(1).click();
  await list.press("Shift+ArrowDown");
  await list.press("Shift+ArrowDown");
  expect((await snapshot()).selected).toEqual(["card-1", "card-3", "card-5"]);
  await list.press("Shift+ArrowUp");
  expect((await snapshot()).selected).toEqual(["card-1", "card-3"]);
  await list.press("Control+a");
  await list.press("Control+d");
  await expect(cards).toHaveCount(6);
  const titles = (await snapshot()).titles;
  expect(titles.slice(-3)).toEqual(["候车 1 · 副本", "候车 3 · 副本", "候车 5 · 副本"]);
  await page.keyboard.press("Control+z");
  await list.press("Escape");
  await expect(cards).toHaveCount(5);
  await list.getByTitle("收起场次").click();
  await expect(cards).toHaveCount(0);
  await page.getByRole("button", { name: "定位当前镜头" }).click();
  await expect(cards).toHaveCount(5);
  await list.getByTitle("收起场次").click();
  await search.fill("＃０１／０２");
  await search.press("Enter");
  await list.press("Escape");
  await expect(card(2)).toHaveAttribute("aria-current", "true");
  await expect(card(2)).toBeInViewport({ ratio: 0.95 });
});

test("拖动整组镜头只提交一次，Esc 或放到组内不改变选中和撤销记录", async ({ page }) => {
  const { list, card, snapshot } = await storyboard(page);
  await card(2).click({ modifiers: ["Shift"] });
  const before = await snapshot();
  const start = (await card(1).boundingBox())!;
  const end = (await card(4).boundingBox())!;
  const drag = async (y: number) => {
    await page.mouse.move(start.x + 16, start.y + 16);
    await page.mouse.down();
    await page.mouse.move(start.x + 18, y, { steps: 6 });
    await expect(list).toHaveAttribute("data-reordering", "");
  };
  await drag(start.y + start.height + 16);
  await page.mouse.up();
  expect(await snapshot()).toEqual(before);
  await drag(end.y + end.height - 16);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await snapshot()).toEqual(before);
  await drag(end.y + end.height - 16);
  await expect(card(4)).toHaveAttribute("data-insert", "after");
  await page.mouse.up();
  await expect(list).not.toHaveAttribute("data-reordering", "");
  expect(await snapshot()).toMatchObject({
    titles: ["候车 3", "候车 4", "候车 1", "候车 2", "候车 5"],
    history: 1,
    selected: before.selected,
  });
  await page.keyboard.press("Control+z");
  expect(await snapshot()).toEqual(before);
});
