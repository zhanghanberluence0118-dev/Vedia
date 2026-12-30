import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { assembleEpisode, useWorkbenchStore as store } from "../src/store/useWorkbenchStore";
import { frameUs } from "../src/lib/time";
import type { Project } from "../src/types/vedia";

const state = store.getState;
const sample = (): Project =>
  JSON.parse(readFileSync("public/samples/last-train/project.vedia.json", "utf8"));

test("Q 和 W 贴到工程帧，保留当前帧，暂停、更新和定位只通知一次", () => {
  for (const fps of ["25/1", "24000/1001", "30000/1001", "60000/1001"]) {
    for (const side of ["start", "end"] as const) {
      const project = sample();
      project.settings.fps = fps;
      const frame = frameUs(fps);
      const start = Math.round(10 * frame);
      const position = Math.round(9.73 * frame);
      state().loadProject(project, null);
      const take = assembleEpisode(project)[0].picture_take!;
      state().setPlayheadUs(position);
      state().setIsPlaying(true);
      let changes = 0;
      const stop = store.subscribe(() => changes++);
      state().trimPicture(side);
      stop();
      expect(changes).toBe(1);
      const after = state();
      expect(after.isPlaying).toBe(false);
      expect(after.playheadUs).toBe(side === "start" ? 0 : start);
      expect(after.undoStack).toHaveLength(1);
      expect(assembleEpisode(after.project)[0].picture_take).toMatchObject({
        trim_in_us: side === "start" ? start : take.trim_in_us,
        trim_out_us: side === "end" ? Math.round(11 * frame) : take.trim_out_us,
      });
      after.undo();
      expect(state().project).toBe(project);
      expect(state().playheadUs).toBe(position);
      state().redo();
      expect(state().project).toBe(after.project);
      expect(state().playheadUs).toBe(after.playheadUs);
    }
  }
});

test("素材缺失、越界、无需修剪、忙碌和少于 100 毫秒都不写入历史", () => {
  for (const mode of ["missing", "invalid", "start", "end", "busy", "short", "tail"]) {
    const project = sample();
    if (mode === "missing") project.assets.shift();
    if (mode === "invalid") project.assets[0].duration_us = 800000;
    state().loadProject(project, null);
    const shots = assembleEpisode(project);
    const last = shots[shots.length - 1];
    let pos = 400000;
    if (mode === "start") pos = 0;
    if (mode === "end") pos = shots[0].duration_us - 40000;
    if (mode === "short") pos = shots[0].duration_us - 80000;
    if (mode === "tail") pos = last.timeline_start_us + last.duration_us;
    state().setPlayheadUs(pos);
    if (mode === "busy") state().setBusy("处理中");
    state().trimPicture(mode === "end" ? "end" : "start");
    state().setBusy(null);
    expect(state().project, mode).toBe(project);
    expect(state().playheadUs, mode).toBe(pos);
    expect(state().undoStack, mode).toHaveLength(0);
  }
});

test("首尾画面已保留时不修剪帧间的微秒余量", () => {
  const project = sample();
  const [a, b] = project.episodes[0].scenes[0].shots;
  a.picture_takes[0].trim_out_us = 3519000;
  b.picture_takes[0].trim_out_us = 3802000;
  state().loadProject(project, null);
  state().selectShot(b.id);
  state().trimPicture("start");
  expect(state().project).toBe(project);
  const second = assembleEpisode(project)[1];
  state().setPlayheadUs(second.timeline_start_us + second.duration_us - 41000);
  state().trimPicture("end");
  expect(state().project).toBe(project);
  expect(state().undoStack).toHaveLength(0);
});

test("接戏预览的前后镜头不会被刚选完版本的 Q/W 误裁", () => {
  for (const side of ["start", "end"] as const) {
    state().loadProject(sample(), null);
    const shots = assembleEpisode(state().project);
    const target = side === "start" ? shots[3] : shots[0];
    state().activateTake(target.shot_id, "picture", side === "start" ? "v7" : "v2");
    if (side === "end") state().setPlayheadUs(state().loopRange!.endUs - 500000);
    const before = state();
    state().trimPicture(side);
    expect(state().project).toBe(before.project);
    expect(state().selectedShotId).toBe(target.shot_id);
    expect(state().isPlaying).toBe(false);
    expect(state().undoStack).toHaveLength(1);
    expect(state().toast?.text).toContain("相邻镜头");
  }
});

async function narrow(page: Page) {
  await page.setViewportSize({ width: 420, height: 760 });
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const toggle = page.getByRole("button", { name: "检查器", exact: true });
  const sheet = page.getByRole("dialog", { name: "检查器" });
  const choices = sheet.locator(".take-choice");
  const open = async () => {
    await page.keyboard.press("Control+Alt+2");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel("收起检查器")).toBeFocused();
  };
  const preview = async () => {
    await expect(sheet).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(page.locator(".viewer-canvas")).toBeVisible();
    await expect(page.locator("[inert]")).toHaveCount(0);
    await page.keyboard.press("k");
  };
  return { toggle, sheet, choices, open, preview };
}

test("窄窗点选或键盘换版后露出画面，焦点回到检查器按钮且能再次打开", async ({ page }) => {
  const { toggle, sheet, choices, open, preview } = await narrow(page);
  await expect(toggle).toHaveAttribute("aria-keyshortcuts", /Control\+Alt\+2/);
  await toggle.click();
  await choices.nth(1).click();
  await preview();
  await open();
  await expect(choices.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("9");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("3");
  await preview();
  await open();
  await expect(choices.nth(2)).toHaveAttribute("aria-pressed", "true");
  await choices.first().press("Enter");
  await preview();
  await page.keyboard.press("Control+f");
  const find = page.getByLabel("查找分镜");
  await find.fill("雨中候车");
  await find.press("Enter");
  await page.keyboard.press("2");
  await expect(page.locator("[data-workbench-drawer]")).toHaveCount(0);
  await expect(page.locator("[inert]")).toHaveCount(0);
});

test("窄窗取消源监视器仍可浏览，裁剪并选用、对照选用才收起检查器", async ({ page }) => {
  const { sheet, choices, open, preview } = await narrow(page);
  await open();
  const source = page.getByRole("dialog", { name: "源监视器" });
  await choices.nth(1).press("Space");
  await expect(source).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(source).toBeHidden();
  await expect(sheet).toBeVisible();
  await choices.nth(1).press("Space");
  await source.getByRole("button", { name: "裁剪并选用" }).click();
  await preview();
  await open();
  await expect(choices.nth(1)).toHaveAttribute("aria-pressed", "true");
  await choices.nth(2).press("Shift+Enter");
  const compare = page.getByRole("dialog", { name: "版本对照" });
  await compare.getByRole("button", { name: /选用 远景/ }).click();
  await preview();
});

test("浮动面板打开时不接受 Q/W，收起后可精确裁剪并解码新首帧", async ({ page }) => {
  const { open, sheet } = await narrow(page);
  await page.keyboard.press("Control+k");
  const field = page.getByRole("dialog", { name: "命令搜索" }).getByRole("combobox");
  await field.fill("@00:00.389");
  await field.press("Enter");
  await expect(field).toBeHidden();
  await open();
  await page.keyboard.press("q");
  await page.keyboard.press("w");
  await expect(sheet).toContainText("收起面板");
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.keyboard.press("q");
  await expect(page.getByTitle("尚未保存")).toHaveCount(1);
  const monitor = page.locator(".viewer-content video");
  await expect
    .poll(() =>
      monitor.evaluate((el: HTMLVideoElement) =>
        el.readyState >= 2 && !el.seeking && el.paused ? Math.round(el.currentTime * 1000) : null,
      ),
    )
    .toBe(400);
  await page.keyboard.press("Control+z");
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
});
