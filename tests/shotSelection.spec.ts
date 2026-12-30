import { expect, test } from "@playwright/test";
import { assembleEpisode, blankProject, useWorkbenchStore } from "../src/store/useWorkbenchStore";

const current = useWorkbenchStore.getState;
const scenes = () => current().project.episodes[0].scenes;
const rows = () => assembleEpisode(current().project);
const order = () => scenes().map((sc) => sc.shots.map((s) => s.id));
const select = (id: string, mods = {}) => current().selectShot(id, true, mods);

test.beforeEach(() => {
  const p = blankProject();
  const first = p.episodes[0].scenes[0];
  p.episodes[0].scenes = [
    ["a", "b", "c"],
    ["d", "e", "f"],
  ].map((ids, i) => ({
    ...first,
    number: i + 1,
    id: "s" + i,
    shots: ids.map((id, index) => ({
      ...structuredClone(first.shots[0]),
      id,
      title: id,
      number: index + 1,
    })),
  }));
  current().loadProject(p, null);
});

test("Shift 来回调整区间保持起点，⌘ 叠加和取消镜头后主选项有效", () => {
  select("d");
  select("a", { shiftKey: true });
  expect(current().selectedShotIds).toEqual(["a", "b", "c", "d"]);
  expect(current().selectionAnchorId).toBe("d");
  select("e", { shiftKey: true });
  expect(current().selectedShotIds).toEqual(["d", "e"]);
  select("a", { metaKey: true });
  select("b", { ctrlKey: true, shiftKey: true });
  expect(current().selectedShotIds).toEqual(["a", "b", "d", "e"]);
  select("b", { ctrlKey: true });
  expect(current().selectedShotId).toBe("a");
  select("d", { metaKey: true });
  expect(current().selectedShotIds).toEqual(["a", "e"]);
  select("e", { metaKey: true });
  select("a", { metaKey: true });
  expect(current().selectedShotIds).toEqual(["a"]);
  expect(current().selectedShotId).toBe("a");
  expect(current().undoStack).toHaveLength(0);
  current().setSelectedShots(["f", "not-found", "c", "f"], "f", "c");
  expect(current().selectedShotIds).toEqual(["c", "f"]);
  expect(current().selectedShotId).toBe("f");
  expect(current().selectionAnchorId).toBe("c");
  expect(current().playheadUs).toBe(0);
});

test("跨场移动按原片序，保留主选镜头内帧位置、锚点、标记，单步撤销与重做", () => {
  select("d");
  select("b", { shiftKey: true });
  current().setPlayheadUs(3_240_000);
  current().setMark("in");
  const before = current();
  current().moveShots(["d", "b", "c"], "f", "before");
  expect(order()).toEqual([["a"], ["e", "b", "c", "d", "f"]]);
  expect(scenes()[1].shots.map((s) => s.number)).toEqual([1, 2, 3, 4, 5]);
  expect(current().selectedShotIds).toEqual(["b", "c", "d"]);
  expect(current().selectedShotId).toBe("b");
  expect(current().selectionAnchorId).toBe("d");
  expect(current().playheadUs).toBe(6_240_000);
  expect(current().marks).toBe(before.marks);
  expect(current().undoStack.map((s) => s.label)).toEqual(["移动 3 个镜头"]);
  const moved = current();
  current().undo();
  expect(current().project).toBe(before.project);
  expect(current().selectedShotIds).toEqual(before.selectedShotIds);
  expect(current().playheadUs).toBe(before.playheadUs);
  expect(current().redoStack[0].label).toBe("移动 3 个镜头");
  current().redo();
  expect(current().project).toBe(moved.project);
  expect(current().selectedShotIds).toEqual(moved.selectedShotIds);
  expect(current().selectionAnchorId).toBe("d");
  expect(current().playheadUs).toBe(moved.playheadUs);
});

test("移动落在选区、同位置和失效目标时整批取消", () => {
  const before = current();
  current().moveShots(["b", "c"], "c", "after");
  current().moveShots(["e", "f"], "d", "after");
  current().moveShots(["b", "gone"], "c", "after");
  current().moveShots(["a", "c"], "gone", "before");
  current().duplicateShots(["e", "gone"]);
  current().deleteShots(["d", "d"]);
  current().deleteShots(["a", "gone"]);
  current().setSelectedShots([]);
  select("gone");
  expect(current()).toBe(before);
});

test("跨场复制保留入选版本、备注和素材引用，所有版本独立，审片不重复", () => {
  const video = {
    id: "p",
    source_path: "/test.mov",
    file_name: "test.mov",
    kind: "video" as const,
    has_audio: false,
    width: 720,
    height: 1280,
    duration_us: 3e6,
    thumbnail_path: null,
  };
  current().attachAssetsToShot("a", "picture", [
    video,
    { ...video, id: "q", source_path: "/other.mov" },
  ]);
  current().attachAssetsToShot("a", "voice", [
    { ...video, id: "v", source_path: "/voice.wav", kind: "audio", has_audio: true },
  ]);
  const picture = scenes()[0].shots[0].picture_takes[1];
  current().activateTake("a", "picture", picture.id);
  current().updateTake("a", "picture", picture.id, { note: "长镜头", rating: "starred" });
  current().putReview("a", {
    id: "mark",
    category: "节奏",
    text: "留白",
    offset_us: 0,
    picture_id: picture.id,
    voice_id: null,
    picture_in_us: 0,
    voice_in_us: 0,
    redo: false,
    resolved: false,
  });
  select("f");
  select("a", { metaKey: true });
  const before = current();
  current().duplicateShots(["f", "a"]);
  const [a, copy] = scenes()[0].shots;
  const last = scenes()[1].shots[3];
  expect(current().selectedShotIds).toEqual([copy.id, last.id]);
  expect(current().selectedShotId).toBe(copy.id);
  expect(copy.title).toBe("a · 副本");
  expect(copy.active_picture_id).toBe(copy.picture_takes[1].id);
  expect(copy.active_voice_id).toBe(copy.voice_takes[0].id);
  expect(copy.picture_takes[1]).toMatchObject({ note: "长镜头", rating: "starred", asset_id: "q" });
  const takes = [a, copy].flatMap((s) => [...s.picture_takes, ...s.voice_takes]);
  expect(new Set(takes.map((t) => t.id)).size).toBe(6);
  expect(copy.review_marks).toEqual([]);
  expect(a.review_marks).toHaveLength(1);
  expect(current().project.assets).toBe(before.project.assets);
  current().undo();
  expect(current().project).toBe(before.project);
  expect(current().selectedShotIds).toEqual(["a", "f"]);
});

test("整批删除优先选择紧邻镜头，清空后能撤销并恢复选区", () => {
  select("e");
  select("b", { metaKey: true });
  current().deleteShots(current().selectedShotIds);
  expect(order()).toEqual([
    ["a", "c"],
    ["d", "f"],
  ]);
  expect(current().selectedShotIds).toEqual(["c"]);
  current().setSelectedShots(
    rows().map((s) => s.shot_id),
    "d",
  );
  current().deleteShots(current().selectedShotIds);
  expect(order()).toEqual([[], []]);
  expect(current().playheadUs).toBe(0);
  expect(current().selectedShotIds).toEqual([]);
  expect(current().selectedShotId).toBeNull();
  current().undo();
  expect(current().selectedShotIds).toEqual(["a", "c", "d", "f"]);
  expect(current().selectedShotId).toBe("d");
  current().undo();
  expect(current().selectedShotIds).toEqual(["b", "e"]);
  expect(current().selectedShotId).toBe("b");
});

test("列表单步移动回到镜头首帧，撤销仍保留编辑前的帧位置", () => {
  select("b");
  current().setPlayheadUs(3_400_000);
  current().moveShot("b", -1);
  expect(current().playheadUs).toBe(0);
  current().undo();
  expect(current().playheadUs).toBe(3_400_000);
});
