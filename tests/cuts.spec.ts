import { expect, test } from "@playwright/test";
import {
  assembleEpisode,
  blankProject,
  useWorkbenchStore as store,
} from "../src/store/useWorkbenchStore";
import { audioTracks, cueAt } from "../src/components/AudioClip";
import {
  compareCuts,
  cutSummary,
  duplicateCutName,
  indexCut,
  sameCut,
  searchChanges,
  snapshot,
} from "../src/lib/cuts";
import type { Asset, BgmClip, Episode, Take } from "../src/types/vedia";

function fixture(size = 6) {
  const project = blankProject();
  const episode = project.episodes[0],
    scene = episode.scenes[0],
    template = scene.shots[0];
  scene.title = "月台";
  scene.shots = Array.from({ length: size }, (_, i) => ({
    ...structuredClone(template),
    id: "s" + (i + 1),
    title: "镜头 " + (i + 1),
    number: i + 1,
    dialogue_text: "旧台词 " + (i + 1),
  }));
  return { episode, shots: scene.shots, scene, project };
}

function take(id: string, duration = 2_000_000): Take {
  return {
    id,
    asset_id: "asset-" + id,
    label: id,
    trim_in_us: 100_000,
    trim_out_us: duration + 100_000,
    volume: 1,
    rating: "normal",
    note: "",
    created_at: "2026-01-01",
  };
}
function asset(id: string): Asset {
  return {
    id: "asset-" + id,
    file_name: "站台-" + id + ".mp4",
    source_path: "/站台/" + id + ".mp4",
    thumbnail_path: null,
    kind: "video",
    duration_us: 4_000_000,
    width: 1280,
    height: 720,
    has_audio: true,
  };
}
const diff = (a: Episode, b: Episode) => compareCuts(indexCut(a), indexCut(b));

test("离线音轨只计选用且能听见的半开区间，排除静音、零音量与恰好进入片尾的片段", () => {
  const { project, episode, shots } = fixture(3);
  const voice = {
    ...asset("voice"),
    kind: "audio" as const,
    source_path: "offline://asset/asset-voice",
  };
  project.assets = [asset("picture"), voice];
  for (const shot of shots) {
    const pic = { ...take("picture"), id: "p" + shot.id };
    shot.picture_takes = [pic];
    shot.active_picture_id = pic.id;
    shot.voice_takes = [{ ...take("voice", 800000), id: "v" + shot.id }];
  }
  shots[0].active_voice_id = shots[0].voice_takes[0].id;
  shots[1].active_voice_id = shots[1].voice_takes[0].id;
  shots[1].voice_takes[0].muted = true;
  const soundtrack = (id: string, start: number, duration: number): BgmClip => ({
    id,
    asset_id: voice.id,
    label: id,
    muted: false,
    volume: 1,
    timeline_start_us: start,
    trim_in_us: 1e6,
    trim_out_us: 1e6 + duration,
  });
  episode.bgm_clips = [
    soundtrack("overlap", 700000, 800000),
    { ...soundtrack("zero", 2000000, 1000000), volume: 0 },
    { ...soundtrack("mute", 3000000, 1000000), muted: true },
    soundtrack("bound", 6000000, 1000000),
    soundtrack("tail", 5200000, 1000000),
  ];
  const monitor = () =>
    audioTracks(assembleEpisode(project), episode.bgm_clips, project.assets, 6000000);
  const { offline } = monitor();
  expect(offline).toEqual([
    { startUs: 0, endUs: 1500000 },
    { startUs: 5200000, endUs: 6000000 },
  ]);
  expect(cueAt(offline, 1499999, false)).toBeTruthy();
  expect(cueAt(offline, 1500000, false)).toBeNull();
  expect(cueAt(offline, 5199999, false)).toBeNull();
  expect(cueAt(offline, 5200000, false)).toBeTruthy();
  expect(cueAt(offline, 6000000, false)).toBeNull();
  shots[0].voice_takes[0].muted = true;
  for (const clip of episode.bgm_clips) clip.muted = true;
  expect(monitor().offline).toEqual([]);
});

test("比较只看整集内容，能跨序列化识别同版，也检查未选候选、批注和配乐", () => {
  const { episode, shots } = fixture();
  shots[0].picture_takes = [take("v1"), take("v2")];
  shots[0].active_picture_id = "v1";
  const cut = snapshot(episode, "初剪");
  expect(cut.scenes).toBe(episode.scenes);
  expect(sameCut(episode, cut)).toBeTruthy();
  const b = structuredClone(episode);
  const shot = b.scenes[0].shots[0];
  shot.picture_takes[0] = Object.fromEntries(Object.entries(shot.picture_takes[0]).reverse()) as Take;
  shot.voice_takes = [];
  shot.review_marks = undefined;
  b.title = "改集名";
  expect(sameCut(b, cut)).toBeTruthy();
  expect(diff(episode, b)).toEqual([]);
  shot.picture_takes[1].note = "转头再早一帧";
  expect(sameCut(b, cut)).toBeFalsy();
  expect(diff(episode, b)[0].details).toContain("画面候选或备注变化");
  shot.review_marks = [
    {
      id: "n",
      category: "其他",
      text: "修画面",
      offset_us: 0,
      picture_id: "v1",
      voice_id: null,
      picture_in_us: 0,
      voice_in_us: 0,
      redo: true,
      resolved: false,
    },
  ];
  expect(diff(episode, b)[0].details).toContain("审片批注变化");
  const music: BgmClip = {
    id: "m",
    asset_id: "bgm",
    label: "站钟",
    timeline_start_us: 0,
    trim_in_us: 0,
    trim_out_us: 1e6,
    volume: 0.5,
    muted: false,
  };
  episode.bgm_clips = [music];
  b.bgm_clips = [{ ...music, muted: true, fade_in_us: 100_000 }];
  const changed = diff(episode, b).find((d) => d.title === "配乐 · 站钟")!;
  expect(changed.details).toEqual(["静音", "淡入 00:00.100"]);
  const assets = new Map([["bgm", { ...asset("bgm"), file_name: "车站回声.wav" }]]);
  expect(searchChanges(diff(episode, b), "车站回声", assets)).toEqual([changed]);
  expect(searchChanges(diff(episode, b), "修画面 s01-01", assets)[0]).toMatchObject({
    to: { ordinal: 1 },
  });
});

test("配乐行只列出改变的属性，两侧试听各自保留播放起点", () => {
  const { episode } = fixture();
  const track: BgmClip = {
    id: "ambient",
    label: "夜雨",
    asset_id: "rain",
    timeline_start_us: 1100000,
    trim_in_us: 200000,
    trim_out_us: 4e6,
    volume: 0.4,
    muted: false,
    fade_in_us: 400000,
    fade_out_us: 100000,
  };
  episode.bgm_clips = [track];
  const changed = structuredClone(episode);
  Object.assign(changed.bgm_clips[0], {
    timeline_start_us: 2100000,
    volume: 0.6,
    fade_in_us: 0,
    fade_out_us: 600000,
  });
  const result = diff(episode, changed);
  expect(result).toHaveLength(1);
  expect(result[0].details).toEqual(["音量 40% → 60%", "取消淡入", "淡出 00:00.100 → 00:00.600"]);
  expect(result[0].music?.from?.timeline_start_us).toBe(1100000);
  expect(result[0].music?.to?.timeline_start_us).toBe(2100000);
  changed.bgm_clips = [];
  for (const change of [diff(episode, changed), diff(changed, episode)])
    expect(change[0].details).toEqual([
      "00:00.200–00:04.000 · 40%",
      "淡入 00:00.400",
      "淡出 00:00.100",
    ]);
});

test("一次移动穿过千镜只标出被移镜头，插入和删除不会误报其余镜头", () => {
  const { episode } = fixture(1200);
  const moved = structuredClone(episode);
  const rows = moved.scenes[0].shots;
  const [first] = rows.splice(0, 1);
  rows.push(first);
  rows.forEach((s, i) => (s.number = i + 1));
  const changes = diff(episode, moved);
  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({ type: "修改", from: { ordinal: 1 }, to: { ordinal: 1200 } });
  expect(changes[0].details[0]).toContain("镜头顺序");
  const next = structuredClone(episode);
  const group = next.scenes[0].shots;
  group.shift();
  group.splice(300, 0, { ...structuredClone(group[0]), id: "new" });
  group.forEach((shot, i) => (shot.number = i + 1));
  expect(diff(episode, next).map((d) => [d.type, d.to?.shot.id ?? d.from?.shot.id])).toEqual([
    ["新增", "new"],
    ["移除", "s1"],
  ]);
});

test("整场移动只提示一次，跨场调镜与场内顺序分别比较", () => {
  const { episode, scene } = fixture(12);
  const second = { ...scene, id: "other", number: 2, title: "站外", shots: scene.shots.splice(6) };
  second.shots.forEach((s, i) => (s.number = i + 1));
  episode.scenes.push(second);
  const next = structuredClone(episode);
  next.scenes.reverse();
  next.scenes.forEach((s, i) => (s.number = i + 1));
  expect(diff(episode, next).map((c) => c.title)).toEqual(["场次"]);
  const [a, b] = next.scenes;
  const moved = b.shots.splice(1, 1)[0];
  a.shots.push(moved);
  const first = a.shots.shift()!;
  a.shots.push(first);
  const changes = diff(episode, next);
  expect(changes).toHaveLength(3);
  expect(changes[0].details[0]).toContain("所属场次");
  expect(changes[1].details[0]).toContain("镜头顺序");
});

test("画面优先决定长度，配音和空镜补足，其它版本名、文件名和场景可组合搜索", () => {
  const { episode, shots } = fixture(3);
  shots[0].picture_takes = [take("v1"), take("v2", 3_000_000)];
  shots[0].active_picture_id = "v1";
  shots[0].voice_takes = [take("a1", 4_000_000)];
  shots[0].active_voice_id = "a1";
  shots[1].voice_takes = [take("a2", 900_000)];
  shots[1].active_voice_id = "a2";
  shots[2].fallback_duration_us = 50_000;
  expect(cutSummary(episode)).toEqual({ duration: 3_400_000, count: 3 });
  const next = structuredClone(episode);
  const changed = next.scenes[0].shots[0];
  changed.active_picture_id = "v2";
  changed.picture_takes[1].muted = true;
  changed.dialogue_text = "新台词";
  next.scenes[0].shots[1].voice_takes[0].note = "加重语气";
  const changes = diff(episode, next);
  expect(changes[0].details).toEqual(
    expect.arrayContaining(["画面 v1 → v2", "画面静音", "时长 00:02.000 → 00:03.000"]),
  );
  const assets = new Map(["v1", "v2"].map((id) => [asset(id).id, asset(id)]));
  expect(searchChanges(changes, "月台 ＃１  站台-Ｖ２ 旧台词", assets)).toEqual([changes[0]]);
  expect(searchChanges(changes, "#2 加重语气", assets)).toEqual([changes[1]]);
  expect(searchChanges(changes, "＃０１／０２", assets)).toEqual([changes[1]]);
  expect(searchChanges(changes, "#2/2", assets)).toHaveLength(0);
  expect(searchChanges(changes, "#3", assets)).toHaveLength(0);
  shots[0].picture_takes[0].trim_out_us += 10_000;
  expect(cutSummary(episode).duration).toBe(3_410_000);
  expect(indexCut(episode).shots.map((c) => c.start)).toEqual([0, 2_010_000, 2_910_000]);
});

test("同集名称去掉首尾空格并匹配等价 Unicode，重命名会排除自身", () => {
  const { episode } = fixture();
  const a = snapshot(episode, "Café"),
    b = snapshot(episode, "粗剪");
  expect(duplicateCutName([a, b], " Cafe\u0301 ")).toBeTruthy();
  expect(duplicateCutName([a, b], "Café", a.id)).toBeFalsy();
  expect(duplicateCutName([a, b], " 粗剪 ", a.id)).toBeTruthy();
});

test("仅候选备注变化也保留恢复前方案，恢复后可撤销并复用已有备份", () => {
  const { project, episode, shots } = fixture();
  project.assets = [asset("v1"), asset("v2")];
  shots[0].picture_takes = [take("v1"), take("v2")];
  shots[0].active_picture_id = "v1";
  const base = snapshot(episode, "初剪");
  episode.cuts = [base];
  const get = store.getState;
  get().loadProject(project, null);
  get().updateTake("s1", "picture", "v2", { note: "备选另有对白" });
  const before = get().project;
  get().restoreCut(base.id);
  const restored = get().project.episodes[0];
  expect(restored.cuts).toHaveLength(2);
  expect(restored.cuts![0].scenes[0].shots[0].picture_takes[1].note).toBe("备选另有对白");
  expect(sameCut(restored, base)).toBeTruthy();
  get().undo();
  expect(get().project).toBe(before);
  get().redo();
  get().restoreCut(restored.cuts![0].id);
  expect(get().project.episodes[0].cuts).toHaveLength(2);
  expect(sameCut(get().project.episodes[0], before.episodes[0])).toBeTruthy();
});
