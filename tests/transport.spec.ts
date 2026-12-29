import { test, expect, type Page } from "@playwright/test";
import { advancePlayhead, markFrame, nextRate } from "../src/lib/transport";
import { openEpisode, openThreeShots } from "./episode";
const transport = (page: Page) =>
  page.evaluate(async () => {
    const s = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    return {
      playhead: s.playheadUs,
      rate: s.playbackRate,
      playing: s.isPlaying,
      loop: s.loopRange,
      marks: s.marks,
      history: s.undoStack.length,
    };
  });
test("双向循环保留溢出量，正确处理片尾和最后一帧", () => {
  const l = { startUs: 1000000, endUs: 2000000 };
  expect(advancePlayhead(1999999, 2100001, 1, 5e6, l)).toEqual({ time: 1100000, stop: false });
  expect(advancePlayhead(1000000, 10000, -2, 5e6, l)).toEqual({ time: 1980000, stop: false });
  expect(nextRate(-4, -1)).toBe(-4);
  expect(markFrame({}, "in", 1e6, 1e6, "29.97")).toEqual({ startUs: 967633 });
  expect(markFrame({}, "out", 41667, 41667, "24")).toEqual({ endUs: 41667 });
});
test("J K L 变速切镜、静音倒放和正常播放", async ({ page }) => {
  await openEpisode(page);
  const key = (k: string) => page.keyboard.press(k);
  await key("l");
  await key("l");
  await expect.poll(() => page.locator("video").evaluate((v) => v.playbackRate)).toBe(2);
  await expect.poll(async () => (await transport(page)).playhead).toBeGreaterThan(3350000);
  await key("j");
  await expect.poll(async () => (await transport(page)).playhead).toBeLessThan(2950000);
  await expect
    .poll(() =>
      page
        .locator("video,audio")
        .evaluateAll((nodes: HTMLMediaElement[]) => nodes.every((e) => e.paused)),
    )
    .toBeTruthy();
  await key("k");
  expect(await transport(page)).toMatchObject({ rate: 1, playing: false });
  await key("Space");
  await expect
    .poll(() => page.locator("video").evaluate((v) => [v.paused, v.playbackRate]))
    .toEqual([false, 1]);
});
test("区间循环、清除、快捷键焦点与大屏安全框", async ({ page }) => {
  await openThreeShots(page);
  await expect(page.locator("header")).toBeVisible();
  const key = (k: string) => page.keyboard.press(k);
  for (const k of ["ArrowRight", "i", "Shift+Period", "o", "Shift+Space"]) await key(k);
  await expect(page.getByLabel("标记区间")).toBeVisible();
  await page.waitForTimeout(1200);
  const t = await transport(page);
  expect(t.loop).toEqual({ startUs: 3000000, endUs: 3440000, marked: true });
  expect(t.playhead).toBeGreaterThanOrEqual(3e6);
  expect(t.playhead).toBeLessThan(3440000);
  await key("Alt+x");
  expect(await transport(page)).toMatchObject({ playing: false, loop: null, history: 0, marks: {} });
  await key("f");
  await page.getByTitle("安全框", { exact: true }).click();
  await expect(page.getByLabel("安全框")).toBeVisible();
  await key("Escape");
  await page.getByLabel("工程名称").focus();
  for (const k of ["i", "o", "j", "l", "Control+b", "t", "g"]) await key(k);
  await expect(page.getByLabel("工程名称")).toHaveValue(/iojl.*tg/);
  expect(await transport(page)).toMatchObject({ playing: false, history: 1, marks: {} });
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});
test("分数帧率绝对时间码、帧偏移和逐帧进退", async ({ page }) => {
  await page.goto("/");
  await page.getByTitle("帧率", { exact: true }).selectOption("30000/1001");
  await page.locator("header").click({ position: { x: 1, y: 1 } });
  for (let i = 0; i < 30; i++) await page.keyboard.press("Period");
  expect((await transport(page)).playhead).toBe(1001000);
  for (const [query, position] of [
    ["00:00:02;00", 2002000],
    ["-30f", 1001000],
  ] as const) {
    await page.keyboard.press("g");
    await page.getByLabel("目标时间码").fill(query);
    await page.keyboard.press("Enter");
    expect((await transport(page)).playhead).toBe(position);
  }
});
