import { expect, test } from "@playwright/test";
import { blankProject, useWorkbenchStore as store } from "../src/store/useWorkbenchStore";
import {
  addImports,
  destinations,
  importList,
  inspectFolders,
  prepareImports,
  previewImports,
  relativeFile,
  slotOf,
  suggestFolders,
  verifyImports,
} from "../src/lib/folderImport";
import type { Asset } from "../src/types/vedia";

function fixture() {
  const project = blankProject();
  const episode = project.episodes[0],
    scene = episode.scenes[0],
    base = scene.shots[0];
  scene.title = "月台";
  scene.shots = ["候车", "回望", "回望", "S1-1", "Café"].map((title, i) => ({
    ...structuredClone(base),
    id: "s" + (i + 1),
    title,
    number: i + 1,
    dialogue_text: "电影 " + i,
  }));
  const other = structuredClone(episode);
  other.id = "其他集";
  other.scenes[0].shots = other.scenes[0].shots.map((s) => ({ ...s, id: "other" + s.id }));
  project.episodes.unshift(other);
  return { project, scene, shots: scene.shots };
}

function asset(path: string, id: string): Asset {
  const audio = slotOf(path) === "voice";
  return {
    id,
    source_path: path,
    file_name: path.split("/").pop()!,
    kind: audio ? "audio" : /\.png$/i.test(path) ? "image" : "video",
    duration_us: 2_000_000,
    has_audio: audio,
    width: audio ? null : 1920,
    height: audio ? null : 1080,
    thumbnail_path: null,
  };
}

test("仅建议本集唯一匹配项，标题重名或与场镜号冲突时要求确认，不按前缀猜测", () => {
  const { project } = fixture();
  expect(destinations(project).map((d) => [d.id, d.code, d.index])).toEqual([
    ["s1", "S01-01", 1],
    ["s2", "S01-02", 2],
    ["s3", "S01-03", 3],
    ["s4", "S01-04", 4],
    ["s5", "S01-05", 5],
  ]);
  const names = [
    "回望",
    "候车",
    " S1-1 ",
    "SC01_SH02",
    "第１场第３镜",
    "Ｓ０１－０４",
    "Cafe\u0301",
    "S01-02 重做",
  ];
  const rows = suggestFolders(project, {
    groups: Object.fromEntries(names.map((name) => [name, ["/集/" + name + "/1.mp4"]])),
    loose: 1,
  });
  const map = new Map(rows.map((r) => [r.name, r]));
  expect(names.map((name) => map.get(name)?.shotId)).toEqual([
    "",
    "s1",
    "",
    "s2",
    "s3",
    "s4",
    "s5",
    "",
  ]);
  expect(map.get("回望")?.candidates).toEqual(["s2", "s3"]);
  expect(map.get(" S1-1 ")?.candidates).toEqual(["s1", "s4"]);
  expect(rows.every((r) => !r.enabled)).toBeTruthy();
  expect(() => importList(project, rows)).toThrow("请先选择");
  map.get("回望")!.enabled = true;
  expect(() => importList(project, rows)).toThrow("回望");
  map.get("回望")!.shotId = "s2";
  map.get("SC01_SH02")!.enabled = true;
  expect(inspectFolders(project, rows).repeated).toEqual(new Set(["s2"]));
  expect(() => importList(project, rows)).toThrow("多个目录");
  map.get("回望")!.shotId = "s3";
  expect(importList(project, rows).jobs).toHaveLength(2);
});

test("嵌套同名文件按路径区分，数字排序、逐项排除、配音与重复导入均按目标镜头处理", () => {
  const { project, shots } = fixture();
  const p = "/第一集/候车/",
    a = p + "v2.mp4",
    b = p + "v10.mp4",
    c = p + "新一轮/v2.mp4",
    d = p + "对白.AAC",
    e = p + "删去.png";
  expect(relativeFile(c, "/第一集/", "候车")).toBe("新一轮/v2.mp4");
  expect(relativeFile("D:\\样片\\候车\\二轮\\v2.mp4", "D:\\样片")).toBe("候车/二轮/v2.mp4");
  expect(() => slotOf("/视频.txt")).toThrow("不支持");
  const [row] = suggestFolders(project, { groups: { 候车: [e, b, c, d, a, a] }, loose: 2 });
  expect(row.paths.filter((x) => x === a || x === b)).toEqual([a, b]);
  row.enabled = true;
  row.excluded = [...row.paths];
  expect(() => importList(project, [row])).toThrow("至少选择一个");
  row.excluded = [e];
  const first = asset(a, "a"),
    other = asset(b, "b");
  addImports(project, [
    { shotId: "s1", slot: "picture", asset: first, reused: false },
    { shotId: "s2", slot: "picture", asset: other, reused: false },
  ]);
  const { jobs, skipped } = importList(project, [row]);
  expect(skipped).toBe(1);
  expect(jobs).toHaveLength(3);
  expect(jobs.find((j) => j.path === d)?.slot).toBe("voice");
  const batch = prepareImports(
    project,
    jobs,
    jobs.map((j, i) => asset(j.path, "fresh" + i)),
  );
  expect(batch.find((j) => j.asset.source_path === b)).toMatchObject({ asset: other, reused: true });
  expect(batch.find((j) => j.asset.source_path === c)?.reused).toBe(false);
  const original = shots[0].active_picture_id;
  addImports(project, batch);
  expect(project.assets).toHaveLength(4);
  expect(shots[0].active_picture_id).toBe(original);
  expect(shots[0].voice_takes).toHaveLength(1);
  expect(() => importList(project, [row])).toThrow("无需重复导入");
  row.excluded = [];
  expect(importList(project, [row])).toEqual({
    jobs: [{ path: e, slot: "picture", shotId: "s1" }],
    skipped: 4,
  });
});

test("逐项预检拒绝改名、错位或错误类型，确认阶段重新核对每份文件的源路径与媒体参数", () => {
  const { project } = fixture();
  const paths = ["/集/候车/1.mp4", "/集/候车/2.mp4", "/集/候车/静帧.png", "/集/候车/对白.wav"];
  const [row] = suggestFolders(project, { groups: { 候车: paths }, loose: 0 });
  const { jobs } = importList(project, [{ ...row, enabled: true }]);
  const files = jobs.map(({ path }, i) => asset(path, "src" + i));
  const batch = prepareImports(project, jobs, files);
  expect(() => prepareImports(project, jobs, files.slice(1))).toThrow("数量");
  expect(() => verifyImports(batch, files.slice(1))).toThrow("数量");
  expect(() => verifyImports(batch, [...files].reverse())).toThrow("素材参数");
  const firstVideo = files.findIndex((f) => f.kind === "video");
  for (const change of [
    { file_name: "改名.mp4" },
    { kind: "image" as const },
    { source_path: "/别处/1.mp4" },
    { duration_us: 0 },
  ]) {
    const bad = files.map((f, i) => (i === firstVideo ? { ...f, ...change } : f));
    expect(() => prepareImports(project, jobs, bad)).toThrow("参数与预期类型不符");
    expect(() => verifyImports(batch, bad)).toThrow("素材参数");
  }
  const changed = files.map((f) => ({ ...f, duration_us: f.duration_us + 1 }));
  expect(() => verifyImports(batch, changed)).toThrow("素材参数");
  expect(() =>
    prepareImports(
      project,
      jobs,
      files.map((f) => ({ ...f, id: "重复" })),
    ),
  ).toThrow("编号冲突");
  project.assets = [changed[0]];
  expect(() => prepareImports(project, jobs, files)).toThrow("原素材参数已变化");
  expect(() =>
    verifyImports(
      batch,
      files.map((f) => ({ ...f, id: "其他" + f.id })),
    ),
  ).not.toThrow();
});

test("预览和实际版本编号一致，保留已有选择和主动留空，整批一次撤销或重做", () => {
  const { project, shots } = fixture();
  addImports(
    project,
    ["s1", "s1", "s2"].map((shotId, i) => ({
      shotId,
      slot: "picture",
      asset: asset("/旧片/" + i + ".mp4", "old" + i),
      reused: false,
    })),
  );
  shots[0].picture_takes[0].label = "v8";
  shots[0].picture_takes[1].label = "第93次修改";
  shots[1].active_picture_id = null;
  const batch = ["s1", "s1", "s2", "s3", "s3", "s3"].map((shotId, i) => {
    const path = "/新片/" + i + (i === 4 ? ".wav" : ".mp4");
    return { shotId, slot: slotOf(path), asset: asset(path, "new" + i), reused: false };
  });
  const preview = previewImports(project, batch);
  expect(preview.map((p) => [p.label, p.automatic, p.selected])).toEqual([
    ["v9", false, "v8"],
    ["v10", false, "v8"],
    ["v2", false, ""],
    ["v1", true, "v1"],
    ["v1", true, "v1"],
    ["v2", false, "v1"],
  ]);
  const state = store.getState;
  state().loadProject(project, null);
  state().importShotAssets(batch);
  const updated = state().project;
  const [first, second, third] = updated.episodes[1].scenes[0].shots;
  expect(first.picture_takes.map((t) => t.label)).toEqual(["v8", "第93次修改", "v9", "v10"]);
  expect(first.active_picture_id).toBe(shots[0].active_picture_id);
  expect(second.active_picture_id).toBeNull();
  expect(third.active_picture_id).toBe(third.picture_takes[0].id);
  expect(third.picture_takes.map((t) => t.label)).toEqual(["v1", "v2"]);
  expect(third.active_voice_id).toBe(third.voice_takes[0].id);
  expect(state().undoStack).toHaveLength(1);
  state().undo();
  expect(state().project).toBe(project);
  state().redo();
  expect(state().project).toBe(updated);
});
