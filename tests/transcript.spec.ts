import { test, expect, type Page } from "@playwright/test";
import { openThreeShots } from "./episode";
import { lineBreaks, suggestBreak } from "../src/lib/subtitleLines";
import { cue, replacements, type Cue } from "../src/lib/subtitles";
import type { AssembledShot } from "../src/types/vedia";

const source = "等到港口的灯熄灭，我们就坐最后一班车走。";
const balanced = "等到港口的灯熄灭，\n我们就坐最后一班车走。";
async function panelFor(page: Page, count = 3) {
  await openThreeShots(page);
  if (count !== 3) {
    await page.evaluate(async (count) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const p = structuredClone(store.getState().project);
      const scene = p.episodes[0].scenes[0];
      const original = scene.shots[0];
      scene.shots = Array.from({ length: count }, (_, i) => ({
        ...structuredClone(original),
        number: i + 1,
        id: "id-" + i,
        title: "镜头 " + (i + 1),
        dialogue_text: "末班车 " + (i + 1),
      }));
      store.getState().loadProject(p, null);
    }, count);
  }
  await page.getByRole("button", { name: "字幕校对", exact: true }).click();
  return page.getByRole("complementary", { name: "字幕校对" });
}

test("断行保留原文、整词和手工换行，对未启用、过短、过长或找不到安全断点的台词不建议", () => {
  expect(suggestBreak(source)).toBe(balanced);
  const testCases = [
    "从江上吹来的风越过了最后一座寂静的小城。",
    "All trains will stop at this port.",
    "回到海边去吧，沿着这条路走到车站。",
    "孩子们在沙滩上🏖️，看着夜空里最后的流星。",
  ];
  for (const value of testCases) {
    const after = suggestBreak(value);
    expect(after?.replace("\n", "")).toBe(value);
    const [first, last] = after!.split("\n");
    expect(first).not.toMatch(/[（《「]$/);
    expect(last).not.toMatch(/^[.,，。！？、〉）》]/);
    expect(after).not.toMatch(/[a-zA-Z]\n[a-zA-Z]|🏖\n️/u);
    for (const item of [first, last])
      expect(Array.from(item.replace(/\s/g, "")).length).toBeLessThanOrEqual(16);
  }
  for (const text of [balanced, "短句", "a".repeat(17), "雨".repeat(33), "", source + "\r\n后记"])
    expect(suggestBreak(text)).toBeNull();
  const row = cue(
    { shot_id: "1", dialogue_text: source, subtitle_enabled: true, duration_us: 5e6 } as AssembledShot,
    0,
  );
  expect(lineBreaks([row, { ...row, id: "2", enabled: false }])).toMatchObject([
    { id: "1", before: source, after: balanced },
  ]);
});

test("字面替换估算最大体积，拒绝放大到数百兆的输入", () => {
  expect(() => replacements([{ text: "雨".repeat(20000) } as Cue], "雨", "水".repeat(10000))).toThrow(
    /过长/,
  );
  expect(replacements([{ text: "aaaaa" } as Cue], "aa", "$&")).toMatchObject([
    { after: "$&$&a", count: 2 },
  ]);
});

test("一千镜头只挂载一页，按键跨页定位，翻页暂停跟随，回到当前镜头恢复跟随", async ({ page }) => {
  const panel = await panelFor(page, 1000);
  await expect(panel.locator("article")).toHaveCount(48);
  const line = (n: number) => panel.getByLabel("第" + n + "镜台词");
  await line(48).press("Control+Enter");
  await expect(line(49)).toBeFocused();
  await expect(panel.locator('[aria-current="true"]')).toHaveAttribute("data-cue", "48");
  await line(49).press("Control+Shift+Enter");
  await expect(line(48)).toBeFocused();
  await line(48).press("Escape");
  await panel.getByRole("button", { name: "下一页" }).click();
  await expect(panel.getByRole("button", { name: "跟随播放" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(line(49)).toBeVisible();
  await panel.getByLabel("回到当前镜头").click();
  await expect(line(48)).toBeInViewport();
  await page.keyboard.press("End");
  await expect(line(1000)).toBeInViewport();
  await expect(panel.locator("article")).toHaveCount(40);
  await line(1000).press("Control+Enter");
  await expect(line(1)).toBeFocused();
  await panel.getByLabel("查找台词").fill("末班车 900");
  await panel.getByLabel("查找台词").press("Enter");
  await expect(panel.locator('[aria-current="true"]')).toHaveAttribute("data-cue", "899");
  await line(900).fill("调度");
  await line(900).press("End");
  await line(900).press("Q");
  await expect(line(900)).toHaveValue("调度Q");
  await line(900).press("Escape");
  await expect(panel.locator("article")).toHaveCount(0);
});

test("批量替换跨页勾选，保留排除项，只改本次集数，一次撤销", async ({ page }) => {
  const panel = await panelFor(page, 90);
  await panel.getByLabel("查找台词").fill("末班车");
  await panel.getByRole("button", { name: "替换", exact: true }).click();
  await panel.getByLabel("替换为").fill("最后一趟车");
  await panel.getByLabel("替换为").press("Enter");
  const dialog = page.getByRole("dialog", { name: "预览替换" });
  await expect(dialog.getByRole("checkbox")).toHaveCount(40);
  await dialog.getByLabel("替换第1镜").uncheck();
  await dialog.getByLabel("下一页").click();
  await dialog.getByLabel("替换第60镜").uncheck();
  await dialog.getByLabel("下一页").click();
  await expect(dialog.getByRole("status")).toHaveText("已选 88 镜 / 88 处");
  await dialog.getByRole("button", { name: "确认替换" }).click();
  await expect(panel.locator("article")).toHaveCount(2);
  await expect(panel.getByLabel("第1镜台词")).toHaveValue("末班车 1");
  await expect(panel.getByLabel("第60镜台词")).toHaveValue("末班车 60");
  await panel.getByLabel("清除查找").click();
  await expect(panel.getByLabel("第2镜台词")).toHaveValue("最后一趟车 2");
  await page.keyboard.press("Control+z");
  await expect(panel.getByLabel("第2镜台词")).toHaveValue("末班车 2");
});

test("断行建议只作用于勾选镜头。开关作用于所有匹配项且跳过空台词，均可一次撤销", async ({ page }) => {
  const panel = await panelFor(page);
  const input = (n: number) => panel.getByLabel("第" + n + "镜台词");
  const toggle = (n: number) => panel.getByLabel("第" + n + "镜字幕开关");
  await input(1).fill(source);
  await input(2).fill(source);
  await input(3).fill("");
  async function menu(label: string) {
    await panel.getByRole("button", { name: "更多字幕操作" }).click();
    await page.getByRole("menuitem", { name: label }).click();
  }
  await menu("预览两行排版");
  const dialog = page.getByRole("dialog", { name: "预览断行" });
  await dialog.getByLabel("断行第2镜").uncheck();
  await dialog.getByRole("button", { name: "确认断行" }).click();
  await expect(input(1)).toHaveValue(balanced);
  await expect(input(2)).toHaveValue(source);
  await page.keyboard.press("Control+z");
  await expect(input(1)).toHaveValue(source);
  await menu("关闭结果中的字幕");
  await expect(toggle(1)).not.toBeChecked();
  await expect(toggle(2)).not.toBeChecked();
  await expect(toggle(3)).not.toBeChecked();
  await menu("开启有台词的字幕");
  await expect(toggle(1)).toBeChecked();
  await expect(toggle(2)).toBeChecked();
  await expect(toggle(3)).not.toBeChecked();
  await page.keyboard.press("Control+z");
  await expect(toggle(1)).not.toBeChecked();
  await page.keyboard.press("Control+z");
  await expect(toggle(1)).toBeChecked();
  await expect(toggle(3)).toBeChecked();
});

test("批量预览遇到编辑即阻止确认，同编号另开文档需清除查找、版本状态与旧预览", async ({ page }) => {
  const panel = await panelFor(page);
  const find = panel.getByLabel("查找台词");
  await find.fill("迟到");
  await panel.getByRole("button", { name: "替换", exact: true }).click();
  await panel.getByLabel("替换为").fill("提前");
  await panel.getByLabel("替换为").press("Enter");
  const dialog = page.getByRole("dialog", { name: "预览替换" });
  await expect(dialog.getByLabel("替换第2镜")).toBeChecked();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().updateShotText("shot-2", { dialogue_text: "你迟到了一天。" });
  });
  await expect(dialog.getByRole("alert")).toContainText("工程已变化");
  await expect(dialog.getByText("确认替换")).toBeDisabled();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    s.loadProject(structuredClone(s.project), null);
  });
  await expect(dialog).toHaveCount(0);
  await expect(find).toHaveValue("");
  await expect(panel.getByLabel("替换为")).toHaveCount(0);
  await expect(panel.getByLabel("第2镜台词")).toHaveValue("你迟到了一天。");
});

test("输入法组词期间查找与替换回车均不执行，窄栏实际按钮和输入区不被裁切", async ({ page }) => {
  const panel = await panelFor(page);
  const find = panel.getByLabel("查找台词");
  const composing = { key: "Enter", code: "Enter", isComposing: true };
  await find.fill("迟到");
  await find.dispatchEvent("keydown", composing);
  await expect(panel.locator('[aria-current="true"]')).toHaveCount(0);
  await panel.getByRole("button", { name: "替换", exact: true }).click();
  await panel.getByLabel("替换为").fill("早退");
  await panel.getByLabel("替换为").dispatchEvent("keydown", composing);
  await expect(page.getByRole("dialog", { name: "预览替换" })).toHaveCount(0);
  for (const width of [1300, 1030, 720, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    if (width === 390) {
      const control = page.getByRole("button", { name: "字幕校对", exact: true });
      await expect(control).toHaveAttribute("aria-pressed", "false");
      await control.click();
    }
    await expect(panel).toBeVisible();
    await expect(find).toHaveValue("迟到");
    await expect(panel.getByLabel("替换为")).toHaveValue("早退");
    await expect
      .poll(() =>
        panel.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return [...el.querySelectorAll("input,button,textarea,select")]
            .filter((x) => {
              const b = x.getBoundingClientRect();
              return b.left < r.left - 1 || b.right > r.right + 1;
            })
            .map((x) => x.getAttribute("aria-label") ?? x.textContent);
        }),
      )
      .toEqual([]);
  }
});

test("抽屉收起后，时间线上的字幕和审片入口均能一次点击恢复", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openThreeShots(page);
  for (const title of ["字幕校对", "查看审片批注"]) {
    for (let t = 0; t < 2; t++) {
      const button = page.getByTitle(title, { exact: true });
      await expect(button).toHaveAttribute("aria-pressed", "false");
      await button.click();
      const panel = page.getByRole("dialog", { name: "检查器" });
      await expect(panel).toBeVisible();
      await panel.getByRole("button", { name: "收起检查器" }).click();
      await expect(panel).toHaveCount(0);
    }
  }
});
