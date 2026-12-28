import type { CutContent, EpisodeCut, Shot, Take } from "../types/vedia";
import { formatTimecode, uid } from "./time";

export function snapshot(content: CutContent, name: string): EpisodeCut {
  return {
    id: uid(),
    name,
    created_at: new Date().toISOString(),
    scenes: content.scenes,
    bgm_clips: content.bgm_clips,
  };
}

export function sameCut(a: CutContent, b: CutContent) {
  return (
    JSON.stringify(a.scenes) === JSON.stringify(b.scenes) &&
    JSON.stringify(a.bgm_clips) === JSON.stringify(b.bgm_clips)
  );
}

export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2;
export const MIN_SOURCE_US = 100_000;

export function clampSpeed(speed?: number | null) {
  const value = typeof speed === "number" && Number.isFinite(speed) ? speed : 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, value));
}

export function sourceLength(shot: Shot, picture?: Take | null, voice?: Take | null) {
  const take = picture ?? voice;
  return take
    ? Math.max(MIN_SOURCE_US, take.trim_out_us - take.trim_in_us)
    : Math.max(500_000, shot.fallback_duration_us);
}

export function shotLength(shot: Shot, picture?: Take | null, voice?: Take | null) {
  return Math.max(1, Math.round(sourceLength(shot, picture, voice) / clampSpeed(shot.speed)));
}

export function sourceOffsetUs(timelineOffsetUs: number, speed?: number | null) {
  return Math.round(timelineOffsetUs * clampSpeed(speed));
}

export function indexCut(content: CutContent) {
  let duration = 0;
  const shots = content.scenes.flatMap((scene) =>
    scene.shots.map((shot) => {
      const picture = shot.picture_takes.find((t) => t.id === shot.active_picture_id);
      const voice = shot.voice_takes.find((t) => t.id === shot.active_voice_id);
      const start = duration;
      const length = shotLength(shot, picture, voice);
      duration += length;
      return { scene, shot, picture, voice, start, length };
    }),
  );
  return { shots, duration, content };
}

type Index = ReturnType<typeof indexCut>;
type Entry = Index["shots"][number];
export interface Change {
  type: "新增" | "移除" | "修改";
  title: string;
  details: string[];
  from?: Entry;
  to?: Entry;
}

function takeChanges(name: string, a?: Take, b?: Take) {
  const changes: string[] = [];
  if (a?.id !== b?.id) changes.push(name + " " + (a?.label ?? "无") + " → " + (b?.label ?? "无"));
  if (!a || !b) return changes;
  const range = (t: Take) => formatTimecode(t.trim_in_us) + "–" + formatTimecode(t.trim_out_us);
  if (a.trim_in_us !== b.trim_in_us || a.trim_out_us !== b.trim_out_us)
    changes.push(name + "裁剪 " + range(a) + " → " + range(b));
  if (a.volume !== b.volume)
    changes.push(
      name + "音量 " + Math.round(a.volume * 100) + "% → " + Math.round(b.volume * 100) + "%",
    );
  return changes;
}

// Compare only shared IDs for ordering. Inserting one shot should not flag
// every later shot as moved simply because their absolute time changed.
export function compareCuts(a: Index, b: Index): Change[] {
  const changes: Change[] = [];
  const previous = new Map(a.shots.map((row) => [row.shot.id, row]));
  const next = new Map(b.shots.map((row) => [row.shot.id, row]));
  const order = a.shots.filter((row) => next.has(row.shot.id)).map((row) => row.shot.id);
  let position = 0;
  const different = (x: unknown, y: unknown) => JSON.stringify(x) !== JSON.stringify(y);
  const title = (row: Entry) => row.scene.number + " · " + row.shot.title;
  for (const to of b.shots) {
    const y = to.shot;
    const from = previous.get(y.id);
    if (!from) {
      changes.push({
        type: "新增",
        title: title(to),
        details: [y.dialogue_text || y.picture_description || "空镜头"],
        to,
      });
      continue;
    }
    const x = from.shot;
    const details: string[] = [];
    if (order[position++] !== y.id || to.scene.id !== from.scene.id) details.push("镜头顺序变化");
    if (x.title !== y.title) details.push("标题 " + x.title + " → " + y.title);
    if (x.picture_description !== y.picture_description)
      details.push(
        "画面描述 " + (x.picture_description || "无") + " → " + (y.picture_description || "无"),
      );
    if (x.dialogue_text !== y.dialogue_text)
      details.push("台词 " + (x.dialogue_text || "无") + " → " + (y.dialogue_text || "无"));
    if (x.subtitle_enabled !== y.subtitle_enabled)
      details.push(y.subtitle_enabled ? "启用字幕" : "关闭字幕");
    if (from.length !== to.length)
      details.push("时长 " + formatTimecode(from.length) + " → " + formatTimecode(to.length));
    if (clampSpeed(x.speed) !== clampSpeed(y.speed))
      details.push("变速 " + clampSpeed(x.speed).toFixed(2) + "x → " + clampSpeed(y.speed).toFixed(2) + "x");
    const picture = takeChanges("画面", from.picture, to.picture);
    const voice = takeChanges("配音", from.voice, to.voice);
    details.push(...picture, ...voice);
    if (!picture.length && different(x.picture_takes, y.picture_takes))
      details.push("画面候选或备注变化");
    if (!voice.length && different(x.voice_takes, y.voice_takes))
      details.push("配音候选或备注变化");
    if (different(x.review_marks ?? [], y.review_marks ?? [])) details.push("审片批注变化");
    if (!details.length && different(x.fallback_duration_us, y.fallback_duration_us))
      details.push("默认时长变化");
    if (details.length) changes.push({ type: "修改", title: title(to), details, from, to });
  }
  for (const from of a.shots) {
    if (!next.has(from.shot.id))
      changes.push({
        type: "移除",
        title: title(from),
        details: [from.shot.dialogue_text || from.shot.picture_description || "空镜头"],
        from,
      });
  }
  const scenes = (i: Index) => i.content.scenes.map((s) => [s.id, s.title]);
  if (different(scenes(a), scenes(b)))
    changes.push({ type: "修改", title: "场次", details: ["场次名称、数量或顺序变化"] });
  const music = (i: Index) => new Map(i.content.bgm_clips.map((c) => [c.id, c]));
  const before = music(a),
    after = music(b);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const x = before.get(id),
      y = after.get(id);
    if (!different(x, y)) continue;
    const show = (c: NonNullable<typeof x>) =>
      formatTimecode(c.timeline_start_us) +
      " 起 · " +
      formatTimecode(c.trim_in_us) +
      "–" +
      formatTimecode(c.trim_out_us) +
      " · " +
      (c.muted ? "静音" : Math.round(c.volume * 100) + "%");
    changes.push({
      type: !x ? "新增" : !y ? "移除" : "修改",
      title: "配乐 · " + (y ?? x)!.label,
      details: [(x ? show(x) : "无") + " → " + (y ? show(y) : "无")],
    });
  }
  return changes;
}
