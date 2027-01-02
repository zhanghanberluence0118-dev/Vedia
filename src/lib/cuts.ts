import type { Asset, BgmClip, CutContent, EpisodeCut, Scene, Shot, Take } from "../types/vedia";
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

// Saved edits share immutable subtrees. Stop at the first changed field,
// including notes on unselected takes. A round trip through JSON may omit
// undefined keys or change the order of object properties.
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!equal(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  for (const key of Object.keys(left)) if (!equal(left[key], right[key])) return false;
  for (const key of Object.keys(right))
    if (left[key] === undefined && right[key] !== undefined) return false;
  return true;
}

export function sameCut(a: CutContent, b: CutContent) {
  return equal(a.scenes, b.scenes) && equal(a.bgm_clips, b.bgm_clips);
}

export function duplicateCutName(cuts: EpisodeCut[], name: string, except?: string) {
  const text = name.trim().normalize("NFC");
  return !!text && cuts.some((c) => c.id !== except && c.name.trim().normalize("NFC") === text);
}

export function shotLength(shot: Shot, picture?: Take | null, voice?: Take | null) {
  const take = picture ?? voice;
  return take
    ? Math.max(100_000, take.trim_out_us - take.trim_in_us)
    : Math.max(500_000, shot.fallback_duration_us);
}

function active(takes: Take[], id: string | null) {
  return id ? takes.find((t) => t.id === id) : undefined;
}

type Summary = { count: number; duration: number };
const totals = new WeakMap<Scene[], Summary>();

// The navigator needs counts and lengths, not a shot index for every cut.
export function cutSummary({ scenes }: CutContent) {
  const cached = totals.get(scenes);
  if (cached) return cached;
  let duration = 0,
    count = 0;
  for (const scene of scenes)
    for (const shot of scene.shots) {
      const picture = active(shot.picture_takes, shot.active_picture_id);
      duration += shotLength(
        shot,
        picture,
        picture ? null : active(shot.voice_takes, shot.active_voice_id),
      );
      count++;
    }
  const result = { count, duration };
  if (Object.isFrozen(scenes)) totals.set(scenes, result);
  return result;
}

export function indexCut(content: CutContent) {
  let duration = 0;
  const shots: CutEntry[] = [];
  for (const scene of content.scenes)
    for (const shot of scene.shots) {
      const picture = active(shot.picture_takes, shot.active_picture_id);
      const voice = active(shot.voice_takes, shot.active_voice_id);
      const length = shotLength(shot, picture, voice);
      shots.push({ scene, shot, picture, voice, start: duration, length, ordinal: shots.length + 1 });
      duration += length;
    }
  if (Object.isFrozen(content.scenes)) totals.set(content.scenes, { count: shots.length, duration });
  return { shots, duration, content };
}

export type CutIndex = ReturnType<typeof indexCut>;
export type CutEntry = {
  scene: Scene;
  shot: Shot;
  picture?: Take;
  voice?: Take;
  start: number;
  length: number;
  ordinal: number;
};
export interface Change {
  type: "新增" | "移除" | "修改";
  title: string;
  details: string[];
  from?: CutEntry;
  to?: CutEntry;
  music?: { from?: BgmClip; to?: BgmClip };
}

export function cutShotCode(entry: CutEntry) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return "S" + pad(entry.scene.number) + "-" + pad(entry.shot.number);
}

type Clip = Take | BgmClip;
const range = (t: Clip) => formatTimecode(t.trim_in_us) + "–" + formatTimecode(t.trim_out_us);
const level = (t: Clip) => Math.round(t.volume * 100) + "%";

function compareClip(changes: string[], name: string, a: Clip, b: Clip) {
  if (a.trim_in_us !== b.trim_in_us || a.trim_out_us !== b.trim_out_us)
    changes.push(name + "裁剪 " + range(a) + " → " + range(b));
  if (!!a.muted !== !!b.muted) changes.push(name + (b.muted ? "静音" : "取消静音"));
  if (a.volume !== b.volume) changes.push(name + "音量 " + level(a) + " → " + level(b));
}

function takeChanges(name: string, a?: Take, b?: Take) {
  const changes: string[] = [];
  if (a === b) return changes;
  if (a && b && a.id !== b.id && a.label === b.label) changes.push(name + " " + a.label + " 已换片");
  else if (a?.id !== b?.id || a?.label !== b?.label)
    changes.push(name + " " + (a?.label ?? "无") + " → " + (b?.label ?? "无"));
  else if (a?.asset_id !== b?.asset_id) changes.push(name + "素材已替换");
  if (!a || !b) return changes;
  compareClip(changes, name, a, b);
  if (a.id === b.id) {
    if (a.note !== b.note) changes.push(name + "备注 " + (a.note || "无") + " → " + (b.note || "无"));
    if (a.rating !== b.rating) changes.push(name + "评分变化");
  }
  return changes;
}

// Preserve a longest common ordering among shared shots. Moving one shot
// past a hundred others must not report a hundred unrelated moves.
function movedShots(previous: Map<string, CutEntry>, next: CutEntry[]) {
  const shared: number[] = [];
  const tails: number[] = [];
  const parent: number[] = [];
  const moved = new Set<number>();
  function finishScene() {
    if (tails.length === shared.length) return;
    for (const pos of shared) moved.add(pos);
    for (let at = tails[tails.length - 1]; at >= 0; at = parent[at]) moved.delete(shared[at]);
  }
  let scene: Scene | undefined;
  for (const row of next) {
    // A whole scene can move without changing the order of its shots.
    if (scene !== row.scene) {
      finishScene();
      shared.length = tails.length = parent.length = 0;
      scene = row.scene;
    }
    const from = previous.get(row.shot.id);
    if (!from || from.scene.id !== row.scene.id) continue;
    const pos = from.ordinal;
    let left = 0,
      right = tails.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (shared[tails[mid]] < pos) left = mid + 1;
      else right = mid;
    }
    parent.push(left === 0 ? -1 : tails[left - 1]);
    tails[left] = shared.length;
    shared.push(pos);
  }
  finishScene();
  return moved;
}

function compareShots(a: CutIndex, b: CutIndex, changes: Change[]) {
  const previous = new Map(a.shots.map((row) => [row.shot.id, row]));
  const moved = movedShots(previous, b.shots);
  const title = (row: CutEntry) => row.scene.number + " · " + (row.shot.title || "未命名镜头");
  const summary = (shot: Shot) => shot.dialogue_text || shot.picture_description || "空镜头";
  for (const to of b.shots) {
    const y = to.shot;
    const from = previous.get(y.id);
    if (!from) {
      changes.push({ type: "新增", title: title(to), details: [summary(y)], to });
      continue;
    }
    previous.delete(y.id);
    const x = from.shot;
    const details: string[] = [];
    if (to.scene.id !== from.scene.id)
      details.push("所属场次 " + from.scene.title + " → " + to.scene.title);
    else if (moved.has(from.ordinal))
      details.push("镜头顺序变化 #" + from.ordinal + " → #" + to.ordinal);
    else if (from.ordinal === to.ordinal && x.number !== y.number)
      details.push("镜号 " + x.number + " → " + y.number);
    if (x === y && !details.length) continue;
    if (x.title !== y.title) details.push("标题 " + x.title + " → " + y.title);
    if (x.picture_description !== y.picture_description)
      details.push(
        "画面描述 " + (x.picture_description || "无") + " → " + (y.picture_description || "无"),
      );
    if (x.dialogue_text !== y.dialogue_text)
      details.push("台词 " + (x.dialogue_text || "无") + " → " + (y.dialogue_text || "无"));
    if (x.subtitle_enabled !== y.subtitle_enabled)
      details.push(y.subtitle_enabled ? "启用字幕" : "关闭字幕");
    if ((x.transition_out?.kind ?? null) !== (y.transition_out?.kind ?? null))
      details.push("切点转场变化");
    if (from.length !== to.length)
      details.push("时长 " + formatTimecode(from.length) + " → " + formatTimecode(to.length));
    else if (x.fallback_duration_us !== y.fallback_duration_us) details.push("默认时长变化");
    for (const [label, slot, takes] of [
      ["画面", "picture", "picture_takes"],
      ["配音", "voice", "voice_takes"],
    ] as const) {
      const selected = takeChanges(label, from[slot], to[slot]);
      details.push(...selected);
      if (x[takes].length !== y[takes].length)
        details.push(label + "候选 " + x[takes].length + " → " + y[takes].length);
      else if (!selected.length && !equal(x[takes], y[takes])) details.push(label + "候选或备注变化");
    }
    if (!equal(x.review_marks, y.review_marks)) details.push("审片批注变化");
    if (details.length) changes.push({ type: "修改", title: title(to), details, from, to });
  }
  for (const from of previous.values())
    changes.push({ type: "移除", title: title(from), details: [summary(from.shot)], from });
  const scenes = (i: CutIndex) => i.content.scenes.map((s) => [s.id, s.title, s.number]);
  if (!equal(scenes(a), scenes(b)))
    changes.push({ type: "修改", title: "场次", details: ["场次名称、数量或顺序变化"] });
}

// Start times are shown as playable cues alongside the changed fields.
function musicChanges(a?: BgmClip, b?: BgmClip) {
  const changes: string[] = [];
  if (a && b) {
    if (a.asset_id !== b.asset_id) changes.push("配乐素材已替换");
    if (a.label !== b.label) changes.push("名称 " + a.label + " → " + b.label);
    compareClip(changes, "", a, b);
  } else {
    const clip = (a ?? b)!;
    changes.push(range(clip) + " · " + (clip.muted ? "静音" : level(clip)));
  }
  for (const [field, label] of [
    ["fade_in_us", "淡入"],
    ["fade_out_us", "淡出"],
  ] as const) {
    const before = a?.[field] ?? 0,
      after = b?.[field] ?? 0;
    if (before === after) continue;
    if (before && after)
      changes.push(label + " " + formatTimecode(before) + " → " + formatTimecode(after));
    else if (b && !after) changes.push("取消" + label);
    else changes.push(label + " " + formatTimecode(before || after));
  }
  return changes;
}

export function compareCuts(a: CutIndex, b: CutIndex): Change[] {
  const changes: Change[] = [];
  if (a.content.scenes !== b.content.scenes) compareShots(a, b, changes);
  if (a.content.bgm_clips === b.content.bgm_clips) return changes;
  const music = (i: CutIndex) => new Map(i.content.bgm_clips.map((c) => [c.id, c]));
  const before = music(a),
    after = music(b);
  if (
    !equal(
      [...before.keys()].filter((id) => after.has(id)),
      [...after.keys()].filter((id) => before.has(id)),
    )
  )
    changes.push({ type: "修改", title: "配乐", details: ["配乐顺序变化"] });
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const x = before.get(id),
      y = after.get(id);
    if (equal(x, y)) continue;
    changes.push({
      type: !x ? "新增" : !y ? "移除" : "修改",
      title: "配乐 · " + (y ?? x)!.label,
      details: musicChanges(x, y),
      music: { from: x, to: y },
    });
  }
  return changes;
}

export function searchChanges(changes: Change[], query: string, assets: ReadonlyMap<string, Asset>) {
  const terms = query.trim().normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return changes;
  const codes: RegExpExecArray[] = [];
  const words: string[] = [];
  for (const term of terms) {
    const code = /^#(\d+)(?:\/(\d+))?$/.exec(term);
    if (code) codes.push(code);
    else words.push(term);
  }
  return changes.filter((change) => {
    const entries = [change.from, change.to];
    for (const [, first, second] of codes) {
      if (
        !entries.some((e) =>
          second
            ? e?.scene.number === Number(first) && e.shot.number === Number(second)
            : e?.ordinal === Number(first),
        )
      )
        return false;
    }
    if (!words.length) return true;
    const text = [
      change.title,
      ...change.details,
      ...[change.music?.from, change.music?.to].map((m) => m && assets.get(m.asset_id)?.file_name),
      ...entries.flatMap((e) =>
        e
          ? [
              cutShotCode(e),
              e.scene.title,
              e.shot.title,
              e.shot.dialogue_text,
              e.shot.picture_description,
              ...(e.shot.review_marks?.map((m) => m.category + " " + m.text) ?? []),
              e.picture && assets.get(e.picture.asset_id)?.file_name,
              e.voice && assets.get(e.voice.asset_id)?.file_name,
            ]
          : [],
      ),
    ]
      .join(" ")
      .normalize("NFKC")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
