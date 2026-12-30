import { openThreeShots } from "./episode";
import { expect, test } from "@playwright/test";
import { assembleEpisode, blankProject, useWorkbenchStore } from "../src/store/useWorkbenchStore";
import { splitAt, joinAt } from "../src/lib/split";
import { locateMark, newMark } from "../src/lib/director";
import type { Take } from "../src/types/vedia";

function take(id: string, end: number, start = 0): Take {
  return {
    id,
    asset_id: id,
    label: id,
    created_at: "2026-01-01",
    note: "接戏",
    rating: "starred",
    volume: 0.7,
    muted: true,
    trim_in_us: start,
    trim_out_us: end,
  };
}

function example() {
  const project = blankProject();
  const source = project.episodes[0].scenes[0].shots[0];
  source.picture_takes = [
    take("pic", 3900000, 900000),
    take("alt", 5600000, 200000),
    take("short", 860000),
  ];
  source.active_picture_id = "pic";
  source.voice_takes = [take("voice", 3500000, 100000), take("v2", 5100000)];
  source.active_voice_id = "voice";
  source.dialogue_text = "等一等";
  source.subtitle_enabled = false;
  return { project, source };
}

test("切点对齐整集帧网格，左右段按各自素材入点保留所有可用候选", () => {
  const { project, source } = example();
  const first = {
    ...source,
    id: "earlier",
    picture_takes: [],
    voice_takes: [],
    active_picture_id: null,
    active_voice_id: null,
    fallback_duration_us: 1030000,
  };
  project.episodes[0].scenes[0].shots.unshift(first);
  const previous = structuredClone(project);
  const cut = splitAt(project, assembleEpisode(project), 2043000);
  if ("error" in cut) throw Error(cut.error);
  expect(cut.time).toBe(2040000);
  expect(cut.left.picture_takes.map((t) => t.trim_out_us)).toEqual([1910000, 1210000, 860000]);
  expect(cut.right.picture_takes.map((t) => t.trim_in_us)).toEqual([1910000, 1210000]);
  expect(cut.right.voice_takes[0]).toMatchObject({
    trim_in_us: 1110000,
    muted: true,
    note: "接戏",
    volume: 0.7,
  });
  expect(cut.right.active_voice_id).toBe(cut.right.voice_takes[0].id);
  expect(cut.right.active_picture_id).not.toBe("pic");
  expect(cut.right).toMatchObject({ dialogue_text: "等一等", subtitle_enabled: false });
  expect(project).toEqual(previous);
});

test("短配音结束后不启用其他配音，切点批注属于右段，保存重开后可还原", () => {
  const { project, source } = example();
  source.voice_takes[0].trim_out_us = 850000;
  const row = assembleEpisode(project)[0];
  source.review_marks = [900000, 1000000, 2400000].map((t) => newMark(row, t));
  const original = structuredClone(source);
  const cut = splitAt(project, assembleEpisode(project), 1000000);
  if ("error" in cut) throw Error(cut.error);
  expect(cut.right.active_voice_id).toBeNull();
  expect(cut.right.voice_takes.map((t) => t.label)).toEqual(["v2"]);
  expect(cut.left.review_marks).toHaveLength(1);
  project.episodes[0].scenes[0].shots = [cut.left, cut.right];
  const reopened = JSON.parse(JSON.stringify(project));
  const rows = assembleEpisode(reopened);
  expect(rows[1].review_marks.map((m) => locateMark(rows[1], m).time)).toEqual([1000000, 2400000]);
  expect(rows[1].review_marks.every((m) => !locateMark(rows[1], m).reason)).toBe(true);
  const join = joinAt(reopened, rows, 1000000);
  if ("error" in join) throw Error(join.error);
  expect(join.shot).toEqual(original);
});

test("合并拒绝丢失候选备注、静音和独立字幕", () => {
  const { project } = example();
  const cut = splitAt(project, assembleEpisode(project), 1000000);
  if ("error" in cut) throw Error(cut.error);
  project.episodes[0].scenes[0].shots = [cut.left, cut.right];
  for (const patch of [{ note: "更改" }, { muted: false }, { trim_in_us: 1400000 }]) {
    const draft = structuredClone(project);
    Object.assign(draft.episodes[0].scenes[0].shots[1].picture_takes[1], patch);
    expect(joinAt(draft, assembleEpisode(draft), 1000000)).toHaveProperty("error");
  }
  cut.right.dialogue_text = "台词变化";
  expect(joinAt(project, assembleEpisode(project), 1000000)).toHaveProperty("error");
});

test("占位镜头太短无法分割，历史可原位恢复选镜、标记和播放头", () => {
  const get = useWorkbenchStore.getState;
  const p = blankProject();
  get().loadProject(p, null);
  get().setPlayheadUs(120000);
  get().splitAtPlayhead();
  expect(get().undoStack).toHaveLength(0);
  get().setMark("in");
  get().setPlayheadUs(2400000);
  get().setMark("out");
  const marks = get().marks;
  get().setPlayheadUs(1014000);
  get().setIsPlaying(true);
  get().splitAtPlayhead();
  const right = get().selectedShotId;
  expect(get()).toMatchObject({
    marks,
    playheadUs: 1000000,
    isPlaying: false,
    playbackRate: 1,
    loopRange: null,
  });
  expect(assembleEpisode(get().project).map((s) => s.duration_us)).toEqual([1000000, 2000000]);
  get().undo();
  expect(get()).toMatchObject({
    marks,
    playheadUs: 1014000,
    selectedShotId: assembleEpisode(p)[0].shot_id,
  });
  get().redo();
  expect(get()).toMatchObject({ marks, playheadUs: 1000000, selectedShotId: right });
  get().joinAtPlayhead();
  expect(assembleEpisode(get().project)).toHaveLength(1);
  expect(get()).toMatchObject({ marks, playheadUs: 1000000 });
});

test("快捷键在文本输入时保持安全，切开与合并支持一次撤销", async ({ page }) => {
  await openThreeShots(page);
  const cards = page.locator("aside:first-child [data-shot-drop]");
  await expect(cards).toHaveCount(3);
  await page.evaluate(async () => {
    (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore
      .getState()
      .setPlayheadUs(1000000);
  });
  const search = page.getByLabel("查找分镜");
  await search.press("Control+b");
  await expect(cards).toHaveCount(3);
  await search.press("Escape");
  await page.keyboard.press("Control+b");
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(1)).toContainText(" · 续");
  await page.keyboard.press("Control+Shift+b");
  await expect(cards).toHaveCount(3);
  await page.keyboard.press("Control+z");
  await expect(cards).toHaveCount(4);
  await page.getByRole("button", { name: "合并连续片段" }).click();
  await expect(cards).toHaveCount(3);
});
