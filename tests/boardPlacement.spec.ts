import { expect, test } from "@playwright/test";
import { boardPlan, boardTiming, type BoardSettings } from "../src/lib/boardPlacement";
import { boardCells } from "../src/lib/boardFrames";
import { validateProject } from "../src/lib/projectValidation";
import { assembleEpisode, blankProject, useWorkbenchStore } from "../src/store/useWorkbenchStore";
import type { Asset } from "../src/types/vedia";
const get = useWorkbenchStore.getState;
const settings: BoardSettings = {
  destination: "scene",
  title: "山茶",
  seconds: 2,
  matchShotLength: true,
};
function frames(n: number, prefix = "p"): Asset[] {
  return Array.from({ length: n }, (_, i) => ({
    id: prefix + i,
    kind: "image",
    source_path: "/" + prefix + i + ".png",
    file_name: prefix + i + ".png",
    duration_us: 3_000_000,
    width: 640,
    height: 360,
    thumbnail_path: null,
    has_audio: false,
  }));
}
function place(batch: Asset[], options: Partial<BoardSettings> = {}) {
  const { project, selectedShotId, placeBoardFrames } = get();
  placeBoardFrames(project, selectedShotId, { ...settings, ...options }, batch);
}

test("奇数尺寸与间距不会缩放、重复或切入相邻分镜", () => {
  for (let n = 1; n <= 10; n++)
    for (let m = 1; m <= 10; m++) {
      const cells = boardCells(3839, 2159, { rows: n, columns: m, margin: 13, gap: 7 });
      expect(cells).toHaveLength(n * m);
      const first = cells[0],
        last = cells.at(-1)!;
      expect(first.x).toBe(13);
      expect(first.y).toBe(13);
      expect(last.x + last.width).toBe(3839 - 13);
      expect(last.y + last.height).toBe(2159 - 13);
      expect(
        cells.every(
          (c, i) =>
            c.width === first.width &&
            c.height === first.height &&
            (!(i % m) || c.x >= cells[i - 1].x + first.width + 7) &&
            (i < m || c.y >= cells[i - m].y + first.height + 7),
        ),
      ).toBe(true);
    }
  for (const rows of [-1, 0, 0.5, 11, Infinity, NaN, 33])
    expect(() => boardCells(3840, 2160, { columns: 10, rows })).toThrow();
  expect(() => boardCells(5, 5, { rows: 2, columns: 2, gap: 5 })).toThrow();
  expect(() => boardCells(10, 10, { rows: 2, columns: 2, margin: -1 })).toThrow();
  expect(boardTiming(3, "24000/1001")).toEqual({ frames: 72, duration: 3003000 });
  expect(boardTiming(0.1, "24")).toEqual({ frames: 3, duration: 125000 });
});

test("空白场次不留下多余黑帧，100 格一次撤销、重做，后续只追加新场", () => {
  const p = blankProject();
  get().loadProject(p, null);
  place(frames(100));
  const populated = get().project;
  expect(get().undoStack).toHaveLength(1);
  expect(populated.episodes[0].scenes).toHaveLength(1);
  expect(assembleEpisode(populated).at(-1)).toMatchObject({
    shot_number: 100,
    timeline_start_us: 198000000,
  });
  expect(populated.episodes[0].scenes[0].title).toBe("山茶");
  validateProject(populated);
  get().undo();
  expect(get().project).toBe(p);
  get().redo();
  expect(get().project).toBe(populated);
  place(frames(1, "a"));
  expect(get().project.episodes[0].scenes[0]).toBe(populated.episodes[0].scenes[0]);
  expect(get().playheadUs).toBe(200000000);
  expect(get().selectedShotId).toBe(assembleEpisode(get().project).at(-1)!.shot_id);
});

test("从指定镜头跨场添加，保留导演选片、配音长度、标记与台词，多版本不改已有入选画面", () => {
  const p = blankProject(),
    sc = p.episodes[0].scenes[0],
    a = sc.shots[0];
  a.dialogue_text = "沿着海岸";
  const second = structuredClone(a);
  second.id = "s2";
  second.fallback_duration_us = 5400000;
  p.episodes[0].scenes.push({ ...sc, number: 2, id: "sc2", shots: [second] });
  get().loadProject(p, null);
  get().attachAssetsToShot(a.id, "voice", [
    {
      ...frames(1, "v")[0],
      kind: "audio",
      duration_us: 2600000,
      has_audio: true,
      width: null,
      height: null,
    },
  ]);
  place(frames(2), { destination: "following" });
  expect(get().project.assets.map((a) => a.duration_us)).toEqual([2600000, 2600000, 5400000]);
  const saved = get().project;
  place(frames(3, "b"), { destination: "versions", matchShotLength: false, seconds: 4 });
  const next = get().project,
    shot = next.episodes[0].scenes[0].shots[0];
  expect(shot.active_picture_id).toBe(saved.episodes[0].scenes[0].shots[0].active_picture_id);
  expect(shot.dialogue_text).toBe(a.dialogue_text);
  expect(shot.picture_takes.map((t) => [t.label, t.trim_out_us])).toEqual([
    ["v1", 2600000],
    ["v2", 4000000],
    ["v3", 4000000],
    ["v4", 4000000],
  ]);
  expect(assembleEpisode(next)[1].timeline_start_us).toBe(2600000);
  expect(() => place(frames(4, "more"), { destination: "following" })).toThrow(/只有 2 镜/);
  expect(() => place(frames(1))).toThrow(/重复/);
  expect(get().project).toBe(next);
  validateProject(next);
  get().undo();
  expect(get().project).toBe(saved);
});

test("同编号工程重开后不接收旧任务，场次标题或台词已编辑时只新增", () => {
  const p = blankProject(),
    sc = p.episodes[0].scenes[0];
  sc.title = "原场次";
  expect(boardPlan(p, null, 1, settings).fresh).toBe(false);
  get().loadProject(p, null);
  const { project, selectedShotId } = get();
  get().loadProject(structuredClone(p), null);
  expect(() => get().placeBoardFrames(project, selectedShotId, settings, frames(1))).toThrow(/已更改/);
  place(frames(4));
  expect(get().project.episodes[0].scenes[0]).toEqual(sc);
});
