import { test, expect, type Page } from "@playwright/test";

async function current(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
    const state = s.getState();
    return {
      playing: state.isPlaying,
      time: state.playheadUs,
      history: state.undoStack.length,
      count: state.project.episodes[0].scenes[0].shots[0].review_marks?.length ?? 0,
    };
  });
}

async function notes(page: Page, count = 1000) {
  await page.goto("/");
  await page.evaluate(async (count) => {
    const { useWorkbenchStore: s, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const p = blankProject();
    const first = p.episodes[0].scenes[0].shots[0];
    first.title = "列车入站";
    first.dialogue_text = "下一班还要等多久";
    first.fallback_duration_us = count * 40000;
    first.review_marks = Array.from({ length: count }, (_, i) => ({
      id: "r" + i,
      category: i % 2 === 0 ? "声音" : "人物",
      text: "第" + (i + 1) + "条建议",
      redo: i % 10 === 1,
      resolved: false,
      offset_us: i * 40000,
      picture_id: null,
      voice_id: null,
      picture_in_us: 0,
      voice_in_us: 0,
    }));
    s.getState().loadProject(p, null);
  }, count);
  await page.getByTitle("查看审片批注", { exact: true }).click();
  return page.getByLabel("导演审片");
}

test("千条批注不全量挂载，翻页不跳时间；上下键跨页、循环检索、全文匹配", async ({ page }) => {
  const panel = await notes(page);
  const rows = panel.getByTitle("定位到批注");
  const focused = panel.locator("button[aria-current=true]");
  await expect(rows).toHaveCount(48);
  await panel.getByRole("button", { name: "下一页批注" }).click();
  await expect(rows.first()).toContainText("第49条建议");
  expect(await current(page)).toMatchObject({ time: 0, history: 0, count: 1000 });
  await rows.first().focus();
  await page.keyboard.press("ArrowUp");
  await expect(focused).toContainText("第48条建议");
  await expect(focused).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(focused).toContainText("第49条建议");
  await expect(focused).toBeFocused();
  expect(await current(page)).toMatchObject({ time: 48 * 40000, history: 0 });
  await panel.getByRole("button", { name: "查找批注" }).click();
  const field = panel.getByLabel("批注关键词");
  await expect(field).toBeFocused();
  await field.fill("入站  人物   下一班 第１０００条");
  await expect(rows).toHaveCount(1);
  await field.press("Enter");
  await expect(focused).toContainText("第1000条建议");
  expect(await current(page)).toMatchObject({ time: 999 * 40000, history: 0 });
  await field.press("Escape");
  await expect(field).toHaveValue("");
  await expect(focused).toContainText("第1000条建议");
  await expect(focused).toBeInViewport();
  await field.press("Escape");
  await expect(field).not.toBeVisible();
  await panel.getByRole("button", { name: "下一条批注" }).click();
  await expect(focused).toContainText("第1条建议");
  await panel.getByRole("button", { name: "上一条批注" }).click();
  await expect(focused).toContainText("第1000条建议");
  await panel.getByLabel("筛选批注").selectOption("待补镜");
  await panel.getByRole("button", { name: "上一条批注" }).click();
  await expect(focused).toContainText("第992条建议");
  expect(await current(page)).toMatchObject({ time: 991 * 40000, history: 0, count: 1000 });
});

test("批注快捷保存尊重中文输入；取消删除不写历史，重载同编号文档丢弃旧草稿", async ({ page }) => {
  await page.goto("/");
  // Navigation may finish before React has mounted the keyboard shortcuts.
  await expect(page.getByRole("textbox", { name: "工程名称" })).toHaveValue("未命名工程");
  const dialog = page.getByRole("dialog", { name: "审片批注" });
  await page.keyboard.press("n");
  const text = dialog.getByLabel("问题描述");
  await expect(text).toBeFocused();
  await text.fill("镜头里的光");
  await text.dispatchEvent("compositionstart");
  await text.press("Control+Enter");
  await expect(dialog).toBeVisible();
  expect((await current(page)).history).toBe(0);
  await text.dispatchEvent("compositionend");
  await text.press("Enter");
  await text.pressSequentially("Take B");
  await text.press("Control+Enter");
  const panel = page.getByLabel("导演审片");
  await expect(dialog).toBeHidden();
  await expect(panel).toContainText("Take B");
  expect(await current(page)).toMatchObject({ history: 1, count: 1 });
  await panel.getByTitle("删除批注").click();
  await expect(panel.getByText("确认删除批注")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel.getByTitle("删除批注")).toBeFocused();
  expect(await current(page)).toMatchObject({ history: 1, count: 1 });
  await panel.getByTitle("编辑批注").click();
  await text.fill("不应该写到新工程");
  await page.evaluate(async () => {
    const { useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
    s.getState().loadProject(structuredClone(s.getState().project), null);
  });
  await expect(dialog).toBeHidden();
  await expect(panel).not.toContainText("不应该写到新工程");
  expect(await current(page)).toMatchObject({ history: 0, count: 1 });
});
