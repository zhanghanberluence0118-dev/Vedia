import { expect, test } from "@playwright/test";
import { blankProject, useWorkbenchStore as store } from "../src/store/useWorkbenchStore";
import { addImports } from "../src/lib/folderImport";
import { mediaIndex } from "../src/lib/mediaManager";
import { libraryMatches, reuseSelection } from "../src/lib/mediaLibrary";
import { parseBrowserStoryboard } from "../src/lib/browserDocuments";
import type { Asset } from "../src/types/vedia";

const current = store.getState;
function fixture() {
  const project = blankProject();
  const ep = project.episodes[0];
  ep.scenes = parseBrowserStoryboard("海边,入夜,海浪,回去吧\n海边,远景,灯塔,\n车厢,相遇,屏幕,还有时间");
  const [a, b, c] = ep.scenes.flatMap((s) => s.shots.map((shot) => shot.id));
  const picture = (id: string, source_path: string, duration_us = 3_000_000): Asset => ({
    id,
    kind: "image",
    duration_us,
    width: 900,
    height: 600,
    source_path,
    file_name: source_path.split("/").at(-1)!,
    has_audio: false,
    thumbnail_path: null,
  });
  const first = picture("a", "/月色/月10.png");
  const second = picture("b", "/老城/月2.png", 1_320_000);
  const other = picture("c", "/新城/月2.png");
  const voice: Asset = {
    ...first,
    id: "v",
    file_name: "另一个人.wav",
    source_path: "/录音/另一个人.wav",
    has_audio: true,
    kind: "audio",
    width: null,
    height: null,
  };
  project.assets = [first, second, other, voice];
  addImports(project, [
    { shotId: a, asset: first, reused: true, slot: "picture" },
    { shotId: c, asset: second, reused: true, slot: "picture" },
  ]);
  return { project, a, b, c, first, second, other, voice };
}

test("已选多镜复用已有画面，保留当前选片与镜内位置，空镜自动选用，一次撤销", () => {
  const { project, a, b, c, second } = fixture();
  current().loadProject(project, null);
  current().setSelectedShots([a, b, c], c, a);
  current().setPlayheadUs(6_444_000);
  const selection = reuseSelection(project, current().selectedShotIds, second);
  expect(selection).toMatchObject({ already: 1, filled: 1 });
  expect(selection.jobs.map((j) => j.shotId)).toEqual([a, b]);
  expect(current().reuseAsset("b")).toBe(2);
  const state = current();
  expect(state.playheadUs).toBe(4_764_000);
  expect(state.selectedShotIds).toEqual([a, b, c]);
  expect(state.selectedShotId).toBe(c);
  expect(state.selectionAnchorId).toBe(a);
  expect(state.project.assets).toBe(project.assets);
  const shots = state.project.episodes[0].scenes.flatMap((s) => s.shots);
  expect(shots.map((s) => s.picture_takes.map((t) => t.asset_id))).toEqual([["a", "b"], ["b"], ["b"]]);
  expect(shots[0].active_picture_id).toEqual(shots[0].picture_takes[0].id);
  expect(shots[1].active_picture_id).toEqual(shots[1].picture_takes[0].id);
  expect(shots[0].picture_takes[1].id).not.toEqual(shots[1].picture_takes[0].id);
  expect(current().reuseAsset("b")).toBe(0);
  expect(current().undoStack).toHaveLength(1);
  current().undo();
  expect(current().project).toBe(project);
  expect(current().playheadUs).toBe(6_444_000);
  current().redo();
  expect(current().project).toBe(state.project);
});

test("复用按原片身份去重，文件同名仍可加入，配音不动现有画面，离线素材不可误用", () => {
  const { project, c, second } = fixture();
  project.assets.push({ ...second, id: "d" }, { ...second, id: "lost", source_path: "offline://lost" });
  current().loadProject(project, null);
  current().selectShot(c);
  expect(current().reuseAsset("d")).toBe(0);
  expect(current().reuseAsset("lost")).toBe(0);
  expect(current().reuseAsset("c")).toBe(1);
  expect(current().reuseAsset("v")).toBe(1);
  const shot = current().project.episodes[0].scenes[1].shots[0];
  expect(shot.picture_takes).toHaveLength(2);
  expect(shot.voice_takes).toHaveLength(1);
  expect(shot.active_voice_id).toBe(shot.voice_takes[0].id);
  expect(shot.active_picture_id).toBe(shot.picture_takes[0].id);
});

test("清理只移除指定的未引用记录，保护其他分集、候选、已存方案与静音音乐", () => {
  const { project, first, second, voice, other } = fixture();
  const ep = project.episodes[0];
  const ep2 = structuredClone(ep);
  ep2.id = "episode-two";
  ep2.number = 2;
  ep.cuts = [
    { id: "cut", name: "旧选片", created_at: project.created_at, scenes: ep.scenes, bgm_clips: [] },
  ];
  ep.scenes = parseBrowserStoryboard("再见");
  ep.bgm_clips = [
    {
      id: "music",
      asset_id: voice.id,
      label: "音乐",
      trim_in_us: 0,
      trim_out_us: 1_000_000,
      volume: 0.5,
      muted: true,
      timeline_start_us: 0,
    },
  ];
  ep2.scenes[0].shots[0].picture_takes[0].asset_id = other.id;
  project.episodes.push(ep2);
  project.assets.push({ ...first, id: "unused" }, { ...first, id: "keep" });
  current().loadProject(project, null);
  expect(current().forgetUnused([first.id, second.id, voice.id, other.id, "unused", "no"])).toBe(1);
  expect(current().project.assets.map((a) => a.id)).toEqual(["a", "b", "c", "v", "keep"]);
  expect(current().forgetUnused(["unused"])).toBe(0);
  expect(current().undoStack).toHaveLength(1);
  current().undo();
  expect(current().project).toBe(project);
});

test("素材筛选支持组合关键词、宽度归一、数字排序与全工程未引用统计", () => {
  const { project } = fixture();
  const index = mediaIndex(project);
  const missing = new Set(["a"]);
  expect(
    libraryMatches(project.assets, index, missing, "海边 月１０", "live", "usage").map((a) => a.id),
  ).toEqual(["a"]);
  expect(libraryMatches(project.assets, index, missing, "", "image", "name").map((a) => a.id)).toEqual([
    "b",
    "c",
    "a",
  ]);
  expect(
    libraryMatches(project.assets, index, missing, "", "unused", "imported").map((a) => a.id),
  ).toEqual(["c", "v"]);
  expect(
    libraryMatches(project.assets, index, missing, "", "offline", "name").map((a) => a.id),
  ).toEqual(["a"]);
  expect(project.assets.map((a) => a.id)).toEqual(["a", "b", "c", "v"]);
});
