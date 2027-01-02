import type {
  Asset,
  BgmClip,
  CutContent,
  MediaOrigin,
  ProductionPrefs,
  Project,
  ProjectSettings,
  ReviewMark,
  Shot,
  Take,
} from "../types/vedia";
import { shotLength } from "./cuts";
import { projectRate } from "./time";

type Media = ReadonlyMap<string, Asset>;

function invalid(where: string, reason: string): never {
  throw new Error(where + "，" + reason + "。");
}

function record(value: unknown, where: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(where, "缺少有效的记录");
  const base = Object.getPrototypeOf(value);
  if (base !== null && base !== Object.prototype) invalid(where, "记录格式不正确");
}

function text(value: string, field: string) {
  if (typeof value !== "string") invalid(field, "应为文字");
}

function required(value: string, field: string) {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\u007f]/u.test(value))
    invalid(field, "内容为空或含有无效字符");
}

function date(value: string, field: string) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) invalid(field, "日期无效");
}

function flag(value: boolean, field: string) {
  if (typeof value !== "boolean") invalid(field, "应为开启或关闭");
}

function positive(value: number, field: string) {
  if (!Number.isInteger(value) || value <= 0 || value > 0xffff_ffff) invalid(field, "应为有效的正整数");
}

function time(value: number, field: string) {
  if (!Number.isSafeInteger(value)) invalid(field, "时间超出范围或未按整数微秒记录");
  if (value < 0) invalid(field, "时间不能为负数");
}

// Keep error locations short, ordinal and independent of untrusted document text.
// Indexed iteration also catches sparse recovery arrays.
function rows<T extends { id: string }>(
  list: T[],
  label: string,
  check: (row: T, where: string) => void,
  ids = new Set<string>(),
) {
  if (!Array.isArray(list)) invalid(label + "列表", "缺失或格式不正确");
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const where = label + " " + (i + 1);
    record(item, where);
    required(item.id, where + " 的编号");
    if (ids.has(item.id)) invalid(where, "编号重复");
    ids.add(item.id);
    check(item, where);
  }
  return ids;
}

function origin(value: MediaOrigin | undefined, field: string) {
  if (value === undefined) return;
  record(value, field);
  required(value.provider, field);
}

function production(value: ProductionPrefs | undefined) {
  if (value === undefined) return;
  record(value, "制作偏好");
  if (value.subtitle_position !== undefined && !["bottom", "top"].includes(value.subtitle_position))
    invalid("字幕位置", "请使用底部或顶部");
  if (value.subtitle_max_chars !== undefined) {
    if (!Number.isInteger(value.subtitle_max_chars) || value.subtitle_max_chars < 8 || value.subtitle_max_chars > 32)
      invalid("字幕单行字数", "应在 8 到 32 之间");
  }
  if (value.subtitle_max_lines !== undefined) {
    if (!Number.isInteger(value.subtitle_max_lines) || value.subtitle_max_lines < 1 || value.subtitle_max_lines > 4)
      invalid("字幕行数", "应在 1 到 4 之间");
  }
  if (value.subtitle_default !== undefined) flag(value.subtitle_default, "默认字幕开关");
  if (value.export_captions !== undefined && !["enabled", "all", "none"].includes(value.export_captions))
    invalid("默认导出字幕", "请使用已开启、全部或不附字幕");
}

function settings(s: ProjectSettings) {
  record(s, "工程设置");
  positive(s.width, "工程画面宽度");
  positive(s.height, "工程画面高度");
  if (!Number.isSafeInteger(s.width * s.height)) invalid("工程画面尺寸", "像素数过大");
  positive(s.audio_sample_rate, "工程音频采样率");
  required(s.aspect, "工程画幅");
  const aspect = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(s.aspect.trim());
  if (!aspect || aspect.slice(1).some((part) => !Number.isFinite(+part) || +part <= 0))
    invalid("工程画幅", "请使用 16:9 等有效比例");
  required(s.fps, "工程帧率");
  // The editor stores integer microseconds. Each frame must span at least
  // one tick, including for custom rational rates understood by Rust.
  const rate = /^(\d+)\s*\/\s*(\d+)$/.exec(projectRate(s.fps));
  if (!rate) invalid("工程帧率", "请使用 25 或 30000/1001 等有效帧率");
  const n = Number(rate[1]),
    d = Number(rate[2]);
  positive(n, "工程帧率分子");
  positive(d, "工程帧率分母");
  if (n > 1e6 * d) invalid("工程帧率", "每帧时长不足一微秒");
}

function mediaIndex(list: Asset[]): Media {
  const assets = new Map<string, Asset>();
  rows(list, "素材", (asset, where) => {
    required(asset.file_name, where + " 的文件名");
    required(asset.source_path, where + " 的原件路径");
    if (asset.thumbnail_path !== null) required(asset.thumbnail_path, where + " 的缩略图路径");
    if (!["audio", "video", "image"].includes(asset.kind)) invalid(where, "无法识别素材类型");
    time(asset.duration_us, where + " 的时长");
    if (!asset.duration_us) invalid(where, "素材时长不能为零");
    // Older desktop projects can lack dimensions when ffprobe was absent.
    if (asset.width !== null) positive(asset.width, where + " 的宽度");
    if (asset.height !== null) positive(asset.height, where + " 的高度");
    if (asset.width && asset.height && !Number.isSafeInteger(asset.width * asset.height))
      invalid(where, "像素数过大");
    flag(asset.has_audio, where + " 的音轨标记");
    if (asset.kind === "audio" && !asset.has_audio) invalid(where, "音频素材缺少音轨");
    if (asset.kind === "image" && asset.has_audio) invalid(where, "静态图片不能包含音轨");
    origin(asset.origin, where + " 的来源");
    assets.set(asset.id, asset);
  });
  return assets;
}

function clip(item: Take | BgmClip, where: string, assets: Media, sound: boolean) {
  text(item.label, where + " 的名称");
  required(item.asset_id, where + " 的素材编号");
  const source = assets.get(item.asset_id);
  if (!source) invalid(where, "引用的素材未登记在工程中");
  if ((source.kind === "audio") !== sound)
    invalid(where, sound ? "需要音频素材" : "需要视频或图片素材");
  time(item.trim_in_us, where + " 的入点");
  time(item.trim_out_us, where + " 的出点");
  // A split can leave a very short secondary take or a short music cue.
  if (item.trim_out_us <= item.trim_in_us) invalid(where, "出点必须晚于入点");
  if (item.trim_out_us > source.duration_us) invalid(where, "出点超过素材时长");
  if (!Number.isFinite(item.volume) || item.volume < 0 || item.volume > 2)
    invalid(where, "音量应在 0% 到 200% 之间");
}

function mark(item: ReviewMark, where: string) {
  required(item.category, where + " 的分类");
  text(item.text, where + " 的内容");
  flag(item.redo, where + " 的补镜标记");
  flag(item.resolved, where + " 的解决状态");
  // Mark anchors intentionally survive a trim, replacement or deleted take.
  if (item.picture_id !== null) required(item.picture_id, where + " 的画面编号");
  if (item.voice_id !== null) required(item.voice_id, where + " 的配音编号");
  time(item.offset_us, where + " 的位置");
  time(item.picture_in_us, where + " 的画面入点");
  time(item.voice_in_us, where + " 的配音入点");
  time(item.offset_us + Math.max(item.picture_in_us, item.voice_in_us), where + " 的原片位置");
}

function numbered(item: { number: number; title: string }, where: string) {
  positive(item.number, where + " 的序号");
  text(item.title, where + " 的标题");
}

function content(edit: CutContent, path: string, assets: Media) {
  // A saved cut is a snapshot. Its IDs may be identical to the live edit's.
  const shotIds = new Set<string>(),
    takeIds = new Set<string>(),
    markIds = new Set<string>();
  let duration = 0;

  function track(shot: Shot, where: string, slot: "picture" | "voice") {
    const sound = slot === "voice";
    const name = sound ? "配音" : "画面";
    const list = sound ? shot.voice_takes : shot.picture_takes;
    const active = sound ? shot.active_voice_id : shot.active_picture_id;
    let selected: Take | undefined;
    rows(
      list,
      where + " · " + name + "版本",
      (take, label) => {
        clip(take, label, assets, sound);
        if (take.muted !== undefined) flag(take.muted, label + " 的静音开关");
        if (!["normal", "starred", "rejected"].includes(take.rating)) invalid(label, "版本评级无效");
        text(take.note, label + " 的备注");
        date(take.created_at, label + " 的创建时间");
        origin(take.origin, label + " 的来源");
        if (take.id === active) selected = take;
      },
      takeIds,
    );
    if (active !== null && !selected) invalid(where, "选用的" + name + "版本不在此镜头中");
    return selected;
  }

  function checkShot(shot: Shot, where: string) {
    numbered(shot, where);
    text(shot.picture_description, where + " 的画面描述");
    text(shot.dialogue_text, where + " 的台词");
    flag(shot.subtitle_enabled, where + " 的字幕开关");
    time(shot.fallback_duration_us, where + " 的占位时长");
    if (shot.review_marks !== undefined) rows(shot.review_marks, where + " · 批注", mark, markIds);
    const picture = track(shot, where, "picture");
    const voice = track(shot, where, "voice");
    duration += shotLength(shot, picture, voice);
    time(duration, where + " 的时间线终点");
  }

  rows(edit.scenes, path + " · 场次", (scene, at) => {
    numbered(scene, at);
    rows(scene.shots, at + " · 镜头", checkShot, shotIds);
  });

  rows(edit.bgm_clips, path + " · 配乐", (music, where) => {
    clip(music, where, assets, true);
    flag(music.muted, where + " 的静音开关");
    time(music.timeline_start_us, where + " 的起点");
    time(music.timeline_start_us + (music.trim_out_us - music.trim_in_us), where + " 的终点");
    // Editing may move a cue beyond the cut or compress overlapping fades.
    const { fade_in_us = 0, fade_out_us = 0 } = music;
    time(fade_in_us, where + " 的淡入时长");
    time(fade_out_us, where + " 的淡出时长");
    time(fade_in_us + fade_out_us, where + " 的淡变总时长");
  });
}

// Older builds can leave extra fields. Even those fields are traversed by
// the editor when freezing a project and by JSON when saving it. Match the
// native serde_json nesting limit and allow shared (non-cyclic) snapshots.
function checkNesting(root: Project) {
  const heights = new WeakMap<object, number>();
  function height(item: object, remaining: number): number {
    const known = heights.get(item);
    if (known === 0) invalid("工程数据", "存在循环引用，无法保存");
    if (remaining < (known ?? 1)) invalid("工程数据", "嵌套过深，无法读取");
    if (known !== undefined) return known;
    heights.set(item, 0);
    let size = 1;
    for (const key in item) {
      if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
      const value = (item as Record<string, unknown>)[key];
      if (value && typeof value === "object") size = Math.max(size, 1 + height(value, remaining - 1));
      if (typeof value === "bigint") invalid("工程数据", "含有无法保存的超大整数");
    }
    heights.set(item, size);
    return size;
  }
  height(root, 127);
}

/** Validate the persisted v2 edit without touching its files or mutating it.
 * The caller resolves browser media permissions and paths separately. */
export function validateProject(data: unknown): asserts data is Project {
  record(data, "工程");
  const project = data as Project;
  if (project.schema_version !== 2) invalid("当前仅支持 Vedia v2 工程", "请保留原文件并检查版本");
  required(project.id, "工程编号");
  text(project.name, "工程名称");
  date(project.created_at, "工程创建时间");
  date(project.updated_at, "工程更新时间");
  settings(project.settings);
  production(project.production);
  const assets = mediaIndex(project.assets);
  required(project.active_episode_id, "当前集编号");
  const episodes = rows(project.episodes, "分集", (episode, path) => {
    numbered(episode, path);
    content(episode, path, assets);
    if (episode.cuts !== undefined)
      rows(episode.cuts, path + " · 剪辑方案", (cut, where) => {
        required(cut.name, where + " 的名称");
        date(cut.created_at, where + " 的创建时间");
        content(cut, where, assets);
      });
  });
  if (!episodes.has(project.active_episode_id)) invalid("当前集", "在工程分集中找不到对应编号");
  checkNesting(project);
}
