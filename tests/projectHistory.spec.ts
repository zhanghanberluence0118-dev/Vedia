import { expect, test } from "@playwright/test";
import {
  assembleEpisode,
  blankProject,
  indexAssets,
  useWorkbenchStore,
} from "../src/store/useWorkbenchStore";
import type { Asset, Project } from "../src/types/vedia";

const get = useWorkbenchStore.getState;
const sceneOf = (p: Project) => p.episodes[0].scenes[0];

function populated(count: number) {
  const p = blankProject();
  const scene = sceneOf(p);
  const shot = scene.shots[0];
  scene.shots = Array.from({ length: count }, (_, i) => ({
    ...structuredClone(shot),
    number: i + 1,
    title: "镜头 " + (i + 1),
    id: "shot" + i,
  }));
  const asset: Asset = {
    id: "video",
    source_path: "/films/a.mov",
    file_name: "a.mov",
    kind: "video",
    has_audio: false,
    width: 1920,
    height: 1080,
    duration_us: 3_000_000,
    thumbnail_path: null,
  };
  get().loadProject(p, null);
  get().attachAssetsToShot("shot0", "picture", [asset]);
  return get().project;
}

test("千镜头连续编辑不会复制素材库、未编辑镜头或储存的方案", () => {
  populated(1000);
  get().saveCut("原剪辑");
  const initial = get().project;
  const cut = initial.episodes[0].cuts![0];
  const shots = sceneOf(initial).shots;
  for (let i = 1; i <= 40; i++) {
    get().updateShotText("shot" + i, { title: "改名 " + i });
  }
  expect(get().undoStack).toHaveLength(40);
  for (const { project } of get().undoStack) {
    expect(project.assets).toBe(initial.assets);
    expect(sceneOf(project).shots[999]).toBe(shots[999]);
    expect(project.episodes[0].cuts![0]).toBe(cut);
  }
  expect(sceneOf(get().project).shots[1].title).toBe("改名 1");
  expect(cut.scenes[0].shots[1].title).toBe("镜头 2");
  for (let i = 0; i < 40; i++) get().undo();
  expect(get().project).toBe(initial);
  for (let i = 0; i < 40; i++) get().redo();
  expect(sceneOf(get().project).shots[40].title).toBe("改名 40");
  get().restoreCut(cut.id);
  expect(sceneOf(get().project).shots[40].title).toBe("镜头 41");
  expect(get().project.episodes[0].cuts![1].id).toBe(cut.id);
});

test("同一项目可复用装配结果，重链与撤销切换到正确的素材版本", () => {
  const initial = populated(5);
  const before = assembleEpisode(initial);
  expect(assembleEpisode(initial)).toBe(before);
  get().relinkAsset("video", { ...initial.assets[0], id: "other", source_path: "/films/new.mov" });
  const moved = get().project;
  const after = assembleEpisode(moved);
  expect(after[0].picture_asset?.source_path).toBe("/films/new.mov");
  expect(before[0].picture_asset?.source_path).toBe("/films/a.mov");
  expect(indexAssets(moved.assets)).not.toBe(indexAssets(initial.assets));
  get().undo();
  expect(assembleEpisode(get().project)).toBe(before);
  get().redo();
  expect(assembleEpisode(get().project)).toBe(after);
  // A mutable import is not a live snapshot until loadProject is called.
  const mutable = structuredClone(initial);
  assembleEpisode(mutable);
  sceneOf(mutable).shots[0].title = "归途";
  expect(assembleEpisode(mutable)[0].title).toBe("归途");
});

test("过期目标、同值编辑不产生假历史或清除重做", () => {
  const initial = populated(3);
  get().updateShotText("shot1", { title: "改名" });
  get().undo();
  const before = get();
  get().updateShotText("shot0", { title: "镜头 1" });
  get().updateShotText("已移除", { title: "改名" });
  get().activateTake("shot0", "picture", "已移除");
  expect(get()).toBe(before);
  expect(get().project).toBe(initial);
  get().redo();
  expect(sceneOf(get().project).shots[1].title).toBe("改名");
});

test("读入、另存与恢复只发布一致的保存状态，已过期的保存不能标净新修改", () => {
  populated(8);
  const first = get().project;
  const opened = structuredClone(first);
  const states: Array<[string | null, boolean]> = [];
  const stop = useWorkbenchStore.subscribe((state) => {
    states.push([state.projectPath, state.savedProject === state.project]);
  });
  try {
    get().loadProject(opened, "/project/edit.vedia.json");
    expect(states).toEqual([["/project/edit.vedia.json", true]]);
    get().updateProjectMeta({ name: "成片" });
    const snapshot = get().project;
    get().markSaved(snapshot, "/project/final.vedia.json");
    get().updateProjectMeta({ name: "成片 2" });
    const n = states.length;
    get().markSaved(first, "/project/old.vedia.json");
    expect(states).toHaveLength(n);
    expect(states.at(-1)).toEqual(["/project/final.vedia.json", false]);
    get().undo();
    expect(get().project).toBe(snapshot);
    expect(states.at(-1)).toEqual(["/project/final.vedia.json", true]);
    get().loadProject(structuredClone(snapshot), null, true);
    expect(states.at(-1)).toEqual([null, false]);
    expect(get().savedProject).toBeNull();
  } finally {
    stop();
  }
});
