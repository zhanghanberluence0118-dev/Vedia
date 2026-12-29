import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function openScript(page: Page) {
  await page.getByRole("button", { name: "工程管理", exact: true }).click();
  await page
    .getByRole("dialog", { name: "工程管理" })
    .getByRole("button", { name: "批量导分镜" })
    .click();
  const dialog = page.getByRole("dialog", { name: "批量导分镜" });
  await expect(dialog.getByLabel("分镜内容")).toBeFocused();
  return dialog;
}

async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    const scenes = s.project.episodes[0].scenes;
    const shots = scenes.flatMap((sc) => sc.shots);
    return {
      numbers: scenes.map((sc) => sc.number),
      titles: scenes.map((sc) => sc.title),
      dialogue: shots.map((shot) => shot.dialogue_text),
      selected: shots.findIndex((shot) => shot.id === s.selectedShotId),
      time: s.playheadUs,
      history: s.undoStack.length,
    };
  });
}

test("粘贴分镜后一次导入，追加保留旧镜头，替换已有内容需确认且可撤销", async ({ page }) => {
  await page.goto("/");
  const dialog = await openScript(page);
  const input = dialog.getByLabel("分镜内容");
  await input.fill("场次\t镜头\t画面描述\t台词\n站台\tA\t站台\t车来了吗？\n\tB\t看表\t");
  await expect(dialog.getByRole("status")).toContainText("1 场 · 2 镜");
  await expect(dialog.getByRole("region")).toContainText("车来了吗？");
  await input.press("Control+Enter");
  await expect(dialog).toHaveCount(0);
  const first = await snapshot(page);
  expect(first).toEqual({
    numbers: [1],
    titles: ["站台"],
    dialogue: ["车来了吗？", ""],
    selected: 0,
    time: 0,
    history: 1,
  });

  await openScript(page);
  await expect(input).toHaveValue("");
  await expect(dialog.getByLabel("追加到本集")).toBeChecked();
  await input.fill("# 车厢\n还有两分钟。\n# 出站\n到了。");
  await dialog.getByRole("button", { name: "追加分镜" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await snapshot(page)).toEqual({
    numbers: [1, 2, 3],
    titles: ["站台", "车厢", "出站"],
    dialogue: ["车来了吗？", "", "还有两分钟。", "到了。"],
    selected: 2,
    time: 6_000_000,
    history: 2,
  });
  await page.keyboard.press("Control+z");
  await expect.poll(() => snapshot(page)).toEqual(first);
  await openScript(page);
  await input.fill("另一种结尾。");
  await dialog.getByLabel("替换本集分镜").check();
  const submit = dialog.getByRole("button", { name: "导入分镜", exact: true });
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("批注");
  expect(await snapshot(page)).toEqual(first);
  await input.fill("修改后的结尾。");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await submit.click();
  await dialog.getByRole("button", { name: "确认替换" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await snapshot(page)).dialogue).toEqual(["修改后的结尾。"]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => snapshot(page)).toEqual(first);
});

test("窄屏分镜表能核对全部四列与最后一行，取消保留输入，失效目标不能写入", async ({ page }) => {
  await page.goto("/");
  const dialog = await openScript(page);
  await page.setViewportSize({ width: 390, height: 660 });
  await dialog.getByRole("button", { name: "填入示例" }).click();
  await expect(dialog.getByRole("status")).toContainText("2 场 · 3 镜");
  const input = dialog.getByLabel("分镜内容");
  const content = Array.from(
    { length: 1400 },
    (_, i) => "场次 " + Math.floor(i / 5) + "\t" + i + "\t画面\t台词 " + i,
  ).join("\n");
  await input.fill(content);
  await expect(dialog.getByRole("status")).toContainText("280 场 · 1400 镜");
  const preview = dialog.getByRole("region", { name: "分镜预览" });
  expect(await preview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(preview.getByRole("columnheader")).toHaveCount(4);
  expect(await preview.getByRole("row").count()).toBeLessThan(40);
  await preview.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(preview.getByText("台词 1399", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "导入分镜", exact: true })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.setViewportSize({ width: 1100, height: 700 });
  await openScript(page);
  await expect(input).toHaveValue(content);
  await input.fill("# 只有标题");
  await expect(dialog.getByRole("status")).toContainText("没有可导入");
  await expect(dialog.getByRole("button", { name: "导入分镜", exact: true })).toBeDisabled();
  await input.fill("新场景");
  await expect(dialog.getByRole("status")).toContainText("1 场 · 1 镜");
  await page.evaluate(async () => {
    const { blankProject, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().loadProject(blankProject(), null);
  });
  await expect(dialog.getByRole("status")).toContainText("工程已变化");
  await input.press("Control+Enter");
  expect((await snapshot(page)).dialogue).toEqual([""]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await openScript(page);
  await expect(input).toHaveValue("");
});

test("从工作台和审片面板导出分镜清单、字幕与未处理的补镜", async ({ page }, info) => {
  await page.goto("/");
  const dialog = await openScript(page);
  await dialog.getByLabel("分镜内容").fill("车站,1,雨中,末班车还会来吗？");
  await dialog.getByRole("button", { name: "导入分镜", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  for (const [label, suffix] of [
    ["字幕 SRT", "字幕.srt"],
    ["分镜表 CSV", "分镜清单.csv"],
  ]) {
    await page.getByRole("button", { name: "其他导出格式" }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByText(label, { exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toContain(suffix);
    const path = info.outputPath(suffix);
    await download.saveAs(path);
    expect(await readFile(path, "utf8")).toContain("末班车还会来吗？");
  }
  await page.keyboard.press("n");
  const editor = page.getByRole("dialog", { name: "审片批注" });
  await editor.getByLabel("问题描述").fill("雨伞方向反了");
  await editor.getByLabel("加入补镜清单").check();
  await editor.getByText("保存批注").click();
  const [retakes] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: /导出补镜清单/ }).click(),
  ]);
  expect(retakes.suggestedFilename()).toContain("补镜清单.csv");
  const path = info.outputPath("补镜清单.csv");
  await retakes.saveAs(path);
  expect(await readFile(path, "utf8")).toContain("雨伞方向反了");
});
