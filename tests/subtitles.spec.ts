import { openThreeShots } from "./episode";
import { expect, test } from "@playwright/test";
import { cue, matches, replacements } from "../src/lib/subtitles";
import type { AssembledShot } from "../src/types/vedia";

test("可读性提示、字符统计和替换使用字面值", () => {
  const shot = {
    shot_id: "x",
    dialogue_text: "  你🌧  \n.\n.\n",
    subtitle_enabled: true,
    duration_us: 250000,
  } as AssembledShot;
  const row = cue(shot, 0);
  expect(row.count).toBe(4);
  expect(row.warnings).toEqual(["语速快", "超过两行"]);
  expect(matches(row, "你", "待校对")).toBe(true);
  expect(replacements([row], ".", "$&")[0].after).toBe("  你🌧  \n$&\n$&\n");
  expect(replacements([row], "", "x")).toEqual([]);
  expect(replacements([row], "你", "你")).toEqual([]);
  expect(cue({ ...shot, subtitle_enabled: false }, 0).warnings).toEqual([]);
});

test("按播放头定位字幕，中文输入时不触发跳转，按快捷键逐句校对", async ({ page }) => {
  await openThreeShots(page);
  await page.getByRole("button", { name: "字幕校对", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "字幕校对" });
  const first = panel.getByLabel("第1镜台词");
  const second = panel.getByLabel("第2镜台词");
  await first.fill("第一行\n第二行\n第三行");
  await expect(panel.getByText("超过两行")).toBeVisible();
  await first.dispatchEvent("keydown", {
    key: "Enter",
    code: "Enter",
    ctrlKey: true,
    isComposing: true,
  });
  await expect(first).toBeFocused();
  await first.press("Control+Enter");
  await expect(second).toBeFocused();
  await expect(panel.locator('[aria-current="true"]')).toContainText("镜头 2");
  await second.press("Escape");
  await page.keyboard.press("End");
  await expect(panel.locator('[aria-current="true"]')).toContainText("镜头 3");
  await panel.getByLabel("筛选字幕").selectOption("待校对");
  await expect(panel.locator("article")).toHaveCount(1);
  await first.fill("简短");
  await first.press("End");
  await first.press("a");
  await expect(first).toHaveValue("简短a");
  await first.press("Escape");
  await expect(panel.locator("article")).toHaveCount(0);
  await panel.getByRole("button", { name: "回到当前镜头" }).click();
  await expect(panel.locator("article")).toHaveCount(3);
  await expect(panel.locator('[aria-current="true"]')).toContainText("镜头 1");
  await panel.getByRole("button", { name: "返回版本池" }).click();
  await expect(panel).toHaveCount(0);
});

test("批量替换先预览，保留关闭状态，撤销只需一次", async ({ page }) => {
  await openThreeShots(page);
  await page.getByRole("button", { name: "字幕校对", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "字幕校对" });
  const first = panel.getByLabel("第1镜台词");
  const second = panel.getByLabel("第2镜台词");
  await first.fill("人物A、人物A");
  await second.fill("再见，人物A");
  await panel.getByLabel("第2镜字幕开关").uncheck();
  const search = panel.getByLabel("查找台词");
  await search.fill("人物A");
  await panel.getByRole("button", { name: "替换", exact: true }).click();
  await panel.getByLabel("替换为").fill("人物B");
  const dialog = page.getByRole("dialog", { name: "预览替换" });
  await panel.getByRole("button", { name: "预览替换" }).click();
  await expect(dialog).toContainText("2 镜 / 3 处");
  await expect(dialog).toContainText("再见，人物B");
  await dialog.getByText("取消").click();
  await expect(first).toHaveValue("人物A、人物A");
  await panel.getByRole("button", { name: "预览替换" }).click();
  await dialog.getByText("确认替换").click();
  await panel.getByRole("button", { name: "清除查找" }).click();
  await expect(first).toHaveValue("人物B、人物B");
  await expect(second).toHaveValue("再见，人物B");
  await expect(panel.getByLabel("第2镜字幕开关")).not.toBeChecked();
  await page.keyboard.press("Control+z");
  await expect(first).toHaveValue("人物A、人物A");
  await expect(second).toHaveValue("再见，人物A");
  await expect(panel.getByLabel("第2镜字幕开关")).not.toBeChecked();
});
