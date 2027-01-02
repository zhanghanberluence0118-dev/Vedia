import { expect, test } from "@playwright/test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validateProject } from "../src/lib/projectValidation";
import { newMark } from "../src/lib/director";
import { assembleEpisode, blankProject, useWorkbenchStore } from "../src/store/useWorkbenchStore";
import type { Project } from "../src/types/vedia";

const root = "public/samples";
const original = readFileSync(join(root, "last-train/project.vedia.json"), "utf8");
const sample = (): Project => JSON.parse(original);
const first = (p: Project) => p.episodes[0].scenes[0].shots[0];
const take = (p: Project) => first(p).picture_takes[0];
const mark = (p: Project) => first(p).review_marks![0];
const music = (p: Project) => p.episodes[0].bgm_clips[0];

test("随附样片、旧 v2 工程和无分镜的空集保持原样", () => {
  for (const folder of readdirSync(root)) {
    const path = join(root, folder, "project.vedia.json");
    if (!existsSync(path)) continue;
    const data: unknown = JSON.parse(readFileSync(path, "utf8"));
    const before = structuredClone(data);
    validateProject(data);
    expect(data).toEqual(before);
  }

  const old = sample();
  const episode = old.episodes[0];
  delete episode.cuts;
  for (const scene of episode.scenes)
    for (const shot of scene.shots) {
      delete shot.review_marks;
      for (const t of [...shot.picture_takes, ...shot.voice_takes]) delete t.muted;
    }
  for (const m of episode.bgm_clips) {
    delete m.fade_in_us;
    delete m.fade_out_us;
  }
  // Early v2 could save null dimensions when no probe was installed.
  // Missing files remain addressable for relinking. Paths are opaque here.
  Object.assign(old.assets[0], {
    source_path: "/Volumes/未挂载/候车.mp4",
    width: null,
    height: null,
    thumbnail_path: null,
  });
  old.assets.push({ ...old.assets[0], id: "spare", source_path: "blob:old-session" });
  old.name = "";
  episode.scenes.unshift({ id: "empty", number: 1, title: "", shots: [] });
  old.episodes.push({ id: "empty-episode", number: 2, title: "", scenes: [], bgm_clips: [] });
  old.active_episode_id = "empty-episode";
  for (const fps of ["25", "23.976", "29.97", "59.94", "30000/1001", "48/1"]) {
    old.settings.fps = fps;
    const before = JSON.stringify(old);
    validateProject(old);
    expect(JSON.stringify(old)).toBe(before);
  }
  const blank = blankProject();
  first(blank).title = "";
  validateProject(blank);
  blank.episodes[0].scenes[0].shots = [];
  validateProject(blank);
  blank.episodes[0].scenes = [];
  validateProject(blank);
});

test("分割留下的短配音、过期批注、超过片尾的配乐和共享方案均能重新打开", () => {
  const get = useWorkbenchStore.getState;
  const project = blankProject();
  const original = sample();
  const picture = original.assets.find((a) => a.kind === "video")!;
  const audio = original.assets.find((a) => a.kind === "audio")!;
  get().loadProject(project, null);
  const id = get().selectedShotId!;
  get().attachAssetsToShot(id, "picture", [picture]);
  get().attachAssetsToShot(id, "voice", [{ ...audio, id: "tail", duration_us: 1_002_000 }]);
  get().addBgmAssets([audio]);
  get().updateBgm(music(get().project).id, {
    timeline_start_us: 25_000_000,
    fade_in_us: 9_000_000,
    fade_out_us: 25_000_000,
  });
  get().putReview(id, newMark(assembleEpisode(get().project)[0], 2_000_000));
  const cut = get().saveCut("拆分前");
  const live = get().project;
  expect(Object.isFrozen(live)).toBe(true);
  expect(live.episodes[0].cuts![0].scenes).toBe(live.episodes[0].scenes);
  validateProject(live);

  get().setPlayheadUs(1_000_000);
  get().splitAtPlayhead();
  const right = get().project.episodes[0].scenes[0].shots[1];
  const tail = right.voice_takes[0];
  expect(tail.trim_out_us - tail.trim_in_us).toBe(2_000);
  get().deleteTake(right.id, "picture", right.active_picture_id!);
  const changed = get().project.episodes[0].scenes[0].shots[1];
  expect(changed.review_marks![0].picture_id).toBe(right.active_picture_id);
  expect(changed.picture_takes).toEqual([]);
  const reopened: unknown = JSON.parse(JSON.stringify(get().project));
  validateProject(reopened);
  get().loadProject(reopened, null);
  get().restoreCut(cut);
  validateProject(get().project);
  get().duplicateShots([id]);
  validateProject(get().project);
  get().undo();
  validateProject(get().project);
  get().redo();
  validateProject(get().project);
});

type Change = (p: Project) => unknown;
function rejects(cases: [RegExp, Change][]) {
  for (const [location, change] of cases) {
    const project = sample();
    change(project);
    expect(() => validateProject(project), location.source).toThrow(location);
  }
}

test("损坏的记录、数组、可选字段及错误类型给出中文位置", () => {
  for (const invalid of [null, 42, "工程", [], new Date(), new Map()])
    expect(() => validateProject(invalid)).toThrow(/工程/);
  rejects([
    [/v2/, (p) => (p.schema_version = 3)],
    [/工程编号/, (p) => (p.id = "   ")],
    [/工程名称/, (p) => Object.assign(p, { name: null })],
    [/工程创建时间/, (p) => (p.created_at = "日期未知")],
    [/工程设置/, (p) => Reflect.deleteProperty(p, "settings")],
    [/工程画面宽度/, (p) => (p.settings.width = 12.7)],
    [/工程画面高度/, (p) => (p.settings.height = -1)],
    [/工程画幅/, (p) => (p.settings.aspect = "9:0")],
    [/工程音频采样率/, (p) => (p.settings.audio_sample_rate = 0)],
    [/素材列表/, (p) => Object.assign(p, { assets: {} })],
    [/素材 1.*原件路径/, (p) => (p.assets[0].source_path = "")],
    [/素材 1.*缩略图/, (p) => Object.assign(p.assets[0], { thumbnail_path: 3 })],
    [/素材 1.*宽度/, (p) => (p.assets[0].width = 0)],
    [/素材 1.*像素/, (p) => Object.assign(p.assets[0], { width: 0xffffffff, height: 0xffffffff })],
    [/静态图片.*音轨/, (p) => Object.assign(p.assets[0], { kind: "image", has_audio: true })],
    [/素材 1.*类型/, (p) => Object.assign(p.assets[0], { kind: "unknown" })],
    [/音轨/, (p) => (p.assets.find((a) => a.kind === "audio")!.has_audio = false)],
    [/分集 1.*场次列表/, (p) => Object.assign(p.episodes[0], { scenes: null })],
    [/场次 1.*镜头 1.*记录/, (p) => Reflect.deleteProperty(p.episodes[0].scenes[0].shots, "0")],
    [/镜头 1.*字幕/, (p) => Object.assign(first(p), { subtitle_enabled: "yes" })],
    [/镜头 1.*配音版本列表/, (p) => Reflect.deleteProperty(first(p), "voice_takes")],
    [/镜头 1.*批注列表/, (p) => Object.assign(first(p), { review_marks: null })],
    [/批注 1.*解决/, (p) => Object.assign(mark(p), { resolved: 1 })],
    [/画面版本 1.*静音/, (p) => Object.assign(take(p), { muted: null })],
    [/画面版本 1.*评级/, (p) => Object.assign(take(p), { rating: "favorite" })],
    [/画面版本 1.*备注/, (p) => Object.assign(take(p), { note: [] })],
    [/剪辑方案列表/, (p) => Object.assign(p.episodes[0], { cuts: "空" })],
    [/剪辑方案 1.*配乐列表/, (p) => Reflect.deleteProperty(p.episodes[0].cuts![0], "bgm_clips")],
  ]);
  for (const value of ["25/0", "0", "-30", "25fps", "1/1/1", "1000001", "1e309"])
    rejects([[/工程帧率/, (p) => (p.settings.fps = value)]]);
});

test("各集和方案可共用编号，镜头内的选用关系、同一剪辑的编号及全部素材引用均须有效", () => {
  const project = sample();
  project.episodes.push({ ...structuredClone(project.episodes[0]), id: "other", number: 2 });
  first(project).active_picture_id = null;
  validateProject(project);
  project.episodes[1].cuts![1].scenes[0].shots[2].picture_takes[0].asset_id = "lost";
  expect(() => validateProject(project)).toThrow(
    /分集 2.*剪辑方案 2.*场次 1.*镜头 3.*画面版本 1.*未登记/,
  );
  rejects([
    [/当前集/, (p) => (p.active_episode_id = "not-found")],
    [/当前集/, (p) => (p.episodes = [])],
    [/分集 2.*重复/, (p) => p.episodes.push(p.episodes[0])],
    [/素材 2.*重复/, (p) => (p.assets[1].id = p.assets[0].id)],
    [/场次 2.*重复/, (p) => p.episodes[0].scenes.push(p.episodes[0].scenes[0])],
    [
      /场次 2.*镜头 1.*重复/,
      (p) => p.episodes[0].scenes.push({ id: "s", number: 2, title: "", shots: [first(p)] }),
    ],
    [/配音版本 1.*重复/, (p) => first(p).voice_takes.push(take(p))],
    [/批注 2.*重复/, (p) => first(p).review_marks!.push(mark(p))],
    [/配乐 2.*重复/, (p) => (p.episodes[0].bgm_clips[1].id = music(p).id)],
    [/剪辑方案 2.*重复/, (p) => (p.episodes[0].cuts![1].id = p.episodes[0].cuts![0].id)],
    [
      /选用的画面/,
      (p) => (first(p).active_picture_id = p.episodes[0].scenes[0].shots[1].active_picture_id),
    ],
    [/选用的配音/, (p) => (first(p).active_voice_id = take(p).id)],
    [/画面版本 2.*视频或图片/, (p) => (first(p).picture_takes[1].asset_id = music(p).asset_id)],
    [/配音版本 1.*音频/, (p) => first(p).voice_takes.push({ ...take(p), id: "bad-audio" })],
    [/配乐 1.*音频/, (p) => (music(p).asset_id = take(p).asset_id)],
    [/剪辑方案 1.*配乐 1.*未登记/, (p) => (p.episodes[0].cuts![0].bgm_clips[0].asset_id = "not-found")],
  ]);
});

test("时长、音量、裁剪和累积时间均须可安全运算", () => {
  const max = Number.MAX_SAFE_INTEGER;
  rejects([
    [/素材 1.*时长/, (p) => (p.assets[0].duration_us = 0)],
    [/素材 1.*时长/, (p) => (p.assets[0].duration_us = max + 1)],
    [/镜头 1.*占位/, (p) => (first(p).fallback_duration_us = -1)],
    [/画面版本 1.*音量/, (p) => (take(p).volume = Number.NaN)],
    [/画面版本 1.*入点/, (p) => (take(p).trim_in_us = 0.1)],
    [/画面版本 1.*晚于入点/, (p) => (take(p).trim_in_us = take(p).trim_out_us)],
    [/画面版本 1.*超过素材/, (p) => (take(p).trim_out_us = 8e6)],
    [/批注 1.*位置/, (p) => (mark(p).offset_us = -1)],
    [/批注 1.*原片位置/, (p) => (mark(p).picture_in_us = max)],
    [/配乐 1.*起点/, (p) => (music(p).timeline_start_us = Infinity)],
    [/配乐 1.*终点/, (p) => (music(p).timeline_start_us = max)],
    [/配乐 1.*音量/, (p) => (music(p).volume = 3)],
    [/配乐 1.*淡变总时长/, (p) => (music(p).fade_in_us = max)],
    [/剪辑方案 1.*配乐 1.*淡出/, (p) => (p.episodes[0].cuts![0].bgm_clips[0].fade_out_us = -1)],
    [
      /镜头 2.*时间线终点/,
      (p) => {
        first(p).active_picture_id = null;
        first(p).fallback_duration_us = max;
      },
    ],
  ]);
});

test("附加数据保留旧版设置，阻止恢复记录中的循环引用和过深嵌套", () => {
  const p = Object.assign(blankProject(), { extra: {} as Record<string, unknown> });
  p.extra.ui = { guides: true };
  validateProject(p);
  p.extra.cycle = p;
  expect(() => validateProject(p)).toThrow(/循环引用/);
  delete p.extra.cycle;
  p.extra.integer = 1n;
  expect(() => validateProject(p)).toThrow(/无法保存/);
  delete p.extra.integer;
  let current = p.extra;
  for (let i = 0; i < 160; i++) current = current.nested = {};
  expect(() => validateProject(p)).toThrow(/嵌套过深/);
});

test("可选制作偏好和素材来源不影响旧 v2 工程打开", () => {
  const old = sample();
  validateProject(old);
  old.production = {
    subtitle_position: "top",
    subtitle_max_chars: 16,
    subtitle_max_lines: 2,
    subtitle_default: true,
    export_captions: "enabled",
  };
  old.assets[0].origin = { provider: "local" };
  take(old).origin = { provider: "local" };
  validateProject(old);
  old.production.subtitle_max_chars = 4;
  expect(() => validateProject(old)).toThrow(/字幕单行字数/);
});

test("同一镜头的一千个候选逐一校验，能定位末尾未选用版本的异常", () => {
  const p = sample();
  const source = take(p);
  const shot = first(p);
  shot.picture_takes = Array.from({ length: 1000 }, (_, i) => ({ ...source, id: "candidate-" + i }));
  shot.active_picture_id = shot.picture_takes[0].id;
  validateProject(p);
  shot.picture_takes[999].asset_id = "not-registered";
  expect(() => validateProject(p)).toThrow(/画面版本 1000.*素材未登记/);
});
