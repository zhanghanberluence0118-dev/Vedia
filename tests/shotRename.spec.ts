import { expect, test } from "@playwright/test";
import { previewRename, renameChanges } from "../src/lib/shotRename";
import { blankProject, useWorkbenchStore } from "../src/store/useWorkbenchStore";

function episodeProject() {
  const project = blankProject();
  const scene = project.episodes[0].scenes[0];
  scene.shots.push({
    ...structuredClone(scene.shots[0]),
    id: "shot-2",
    number: 2,
    title: "反应",
  });
  project.episodes[0].scenes.push({
    id: "scene-2",
    number: 2,
    title: "第 2 场",
    shots: [
      {
        ...structuredClone(scene.shots[0]),
        id: "shot-3",
        number: 1,
        title: "远景",
      },
    ],
  });
  return project;
}

test("场-镜和集-流水号规则可预览，选中范围不会改未选镜头", () => {
  const project = episodeProject();
  const sceneRows = previewRename(project, { pattern: "scene-shot", prefix: "S", start: 1, pad: 2 }, "episode");
  expect(sceneRows.map((row) => row.after)).toEqual(["S01-01", "S01-02", "S02-01"]);
  const episodeRows = previewRename(
    project,
    { pattern: "episode-shot", prefix: "EP", start: 1, pad: 3, scenePad: 2 },
    "episode",
  );
  expect(episodeRows.map((row) => row.after)).toEqual(["EP01-001", "EP01-002", "EP01-003"]);
  const selected = previewRename(project, { pattern: "custom", prefix: "A", start: 7, pad: 2 }, "selection", [
    "shot-2",
    "shot-3",
  ]);
  expect(selected.map((row) => row.after)).toEqual(["镜头 1", "A07", "A08"]);
});

test("批量整理镜号写入当前集并支持一次撤销", () => {
  const project = episodeProject();
  useWorkbenchStore.getState().loadProject(project, null);
  const rows = previewRename(project, { pattern: "scene-shot" }, "episode");
  useWorkbenchStore.getState().renameShotTitles(renameChanges(rows));
  const titles = useWorkbenchStore
    .getState()
    .project.episodes[0].scenes.flatMap((scene) => scene.shots.map((shot) => shot.title));
  expect(titles).toEqual(["S01-01", "S01-02", "S02-01"]);
  useWorkbenchStore.getState().undo();
  const restored = useWorkbenchStore
    .getState()
    .project.episodes[0].scenes.flatMap((scene) => scene.shots.map((shot) => shot.title));
  expect(restored).toEqual(["镜头 1", "反应", "远景"]);
});
