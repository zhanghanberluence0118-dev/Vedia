import { openThreeShots } from "./episode";
import { expect, test } from "@playwright/test";
import { assembleEpisode, blankProject, useWorkbenchStore } from "../src/store/useWorkbenchStore";
import { planRipple } from "../src/lib/ripple";
import { locateMark, newMark } from "../src/lib/director";
import type { Marks } from "../src/lib/transport";

function episode() {
  const project = blankProject();
  const ep = project.episodes[0];
  const source = ep.scenes[0].shots[0];
  ep.scenes = [0, 1, 2].map((i) => ({
    id: "scene" + i,
    number: i + 1,
    title: "场次" + i,
    shots: [{ ...source, id: "shot" + i }],
  }));
  return project;
}

test("跨场波纹删除保留空场次与配乐，紧贴非整帧切点不会留下短片段", () => {
  const p = episode();
  const ep = p.episodes[0];
  ep.scenes[0].shots[0].fallback_duration_us = 3010000;
  const plan = planRipple(p, assembleEpisode(p), { startUs: 3000000, endUs: 7000000 });
  if ("error" in plan) throw Error(plan.error);
  expect(plan).toMatchObject({
    startUs: 3010000,
    endUs: 7000000,
    removed: 1,
    trimmed: 1,
    selectedShotId: "shot2",
  });
  expect(plan.scenes.map((s) => s.shots.length)).toEqual([1, 0, 1]);
  expect(plan.scenes[2].shots[0].fallback_duration_us).toBe(2010000);
  expect(ep.scenes[1].shots).toHaveLength(1);
  expect(plan.safety.scenes).toEqual(ep.scenes);
});

test("单镜头中间删除保留版本、字幕和剩余批注的源帧", () => {
  const p = blankProject();
  const shot = p.episodes[0].scenes[0].shots[0];
  shot.dialogue_text = "风停了";
  shot.picture_takes = ["active", "alt"].map((id) => ({
    id,
    asset_id: id,
    label: id,
    trim_in_us: 400000,
    trim_out_us: 3400000,
    volume: 0.5,
    rating: "normal",
    note: "动作接上",
    created_at: "2026",
  }));
  shot.active_picture_id = "active";
  const row = assembleEpisode(p)[0];
  shot.review_marks = [800000, 1000000, 2000000].map((t) => newMark(row, t));
  const plan = planRipple(p, assembleEpisode(p), { startUs: 1000000, endUs: 2000000 });
  if ("error" in plan) throw Error(plan.error);
  expect(plan).toMatchObject({ removed: 0, trimmed: 1, reviews: 1 });
  const [left, right] = plan.scenes[0].shots;
  expect(left.picture_takes[0].trim_out_us).toBe(1400000);
  expect(right.dialogue_text).toBe(shot.dialogue_text);
  expect(right.picture_takes[1]).toMatchObject({ trim_in_us: 2400000, note: "动作接上" });
  expect(right.id).not.toBe(left.id);
  expect(right.picture_takes[0].id).not.toBe(left.picture_takes[0].id);
  p.episodes[0].scenes = plan.scenes;
  const suffix = assembleEpisode(p)[1];
  expect(locateMark(suffix, suffix.review_marks[0])).toMatchObject({ time: 1000000, reason: "" });
});

test("拒绝单个标记、过期区间、过短边角和整集删除", () => {
  const p = episode();
  const marks: Marks[] = [
    { startUs: 1000000 },
    { startUs: 0, endUs: 9000000 },
    { startUs: 120000, endUs: 3000000 },
    { startUs: 3000000, endUs: 9100000 },
    { startUs: 3000000, endUs: 3000000 },
  ];
  for (const mark of marks) expect(planRipple(p, assembleEpisode(p), mark)).toHaveProperty("error");
});

test("确认前检查标记和工程，删除后可撤销、重做、用方案恢复", () => {
  const get = useWorkbenchStore.getState;
  const p = episode();
  p.episodes[0].bgm_clips = [
    {
      id: "music",
      asset_id: "audio",
      label: "配乐",
      timeline_start_us: 2200000,
      trim_in_us: 0,
      trim_out_us: 3000000,
      volume: 0.8,
      muted: false,
    },
  ];
  get().loadProject(p, null);
  get().setPlayheadUs(3000000);
  get().setMark("in");
  get().setPlayheadUs(5960000);
  get().setMark("out");
  const preview = () => {
    const { project, marks } = get();
    const plan = planRipple(project, assembleEpisode(project), marks);
    if ("error" in plan) throw Error(plan.error);
    return plan;
  };
  const old = preview();
  get().setMark("clear");
  get().applyRipple(old);
  expect(get().undoStack).toHaveLength(0);
  get().setPlayheadUs(3000000);
  get().setMark("in");
  get().setPlayheadUs(5960000);
  get().setMark("out");
  const stale = preview();
  get().saveCut("开头");
  get().applyRipple(stale);
  expect(assembleEpisode(get().project)).toHaveLength(3);
  const plan = preview();
  expect(plan.existing).toBe(true);
  get().applyRipple(plan);
  expect(get()).toMatchObject({ marks: {}, playheadUs: 3000000, selectedShotId: "shot2" });
  expect(get().project.episodes[0].cuts).toHaveLength(1);
  expect(get().project.episodes[0].bgm_clips).toEqual(p.episodes[0].bgm_clips);
  get().undo();
  expect(get()).toMatchObject({ marks: plan.marks, playheadUs: 5960000 });
  get().redo();
  expect(assembleEpisode(get().project)).toHaveLength(2);
  get().restoreCut(plan.safety.id);
  expect(get().project.episodes[0].scenes).toEqual(p.episodes[0].scenes);
});

test("区间操作支持取消和键盘确认前预览，输入框内快捷键不触发", async ({ page }) => {
  await openThreeShots(page);
  const cards = page.locator("aside:first-child [data-shot-drop]");
  await expect(cards).toHaveCount(3);
  const button = page.getByRole("button", { name: "波纹删除区间", exact: true });
  await expect(button).toHaveCount(0);
  await page.evaluate(async () => {
    const state = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    state.setPlayheadUs(3000000);
    state.setMark("in");
    state.setPlayheadUs(5960000);
    state.setMark("out");
  });
  await expect(button).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "波纹删除区间" });
  const search = page.getByLabel("查找分镜");
  await search.press("Shift+Backspace");
  await expect(dialog).toHaveCount(0);
  await search.press("Escape");
  await page.keyboard.press("Shift+Delete");
  await expect(dialog).toContainText("00:03.000");
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(3);
  await button.click();
  await dialog.getByRole("button", { name: "确认波纹删除" }).click();
  await expect(cards).toHaveCount(2);
  await expect(button).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(cards).toHaveCount(3);
  await expect(button).toBeVisible();
});
