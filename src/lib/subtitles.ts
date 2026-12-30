import { MAX_MANIFEST } from "./portableIO";
import type { AssembledShot } from "../types/vedia";

export interface DialogueChange {
  id: string;
  before: string;
  after: string;
}

export function cue(shot: AssembledShot, index: number) {
  const text = shot.dialogue_text;
  const lines = text.trim().split(/\r\n?|\n/);
  const lengths = lines.map((line) => Array.from(line.replace(/\s/g, "")).length);
  const count = lengths.reduce((sum, n) => sum + n, 0);
  const cps = (count * 1e6) / shot.duration_us;
  const warnings: string[] = [];
  if (shot.subtitle_enabled) {
    if (!count) warnings.push("缺少字幕");
    if (cps > 8) warnings.push("语速快");
    if (lengths.some((n) => n > 16)) warnings.push("单行过长");
    if (lines.length > 2) warnings.push("超过两行");
  }
  return {
    id: shot.shot_id,
    index,
    name: `${shot.scene_number} · ${shot.title}`,
    text,
    enabled: shot.subtitle_enabled,
    start: shot.timeline_start_us,
    end: shot.timeline_start_us + shot.duration_us,
    count,
    cps,
    warnings,
  };
}

export type Cue = ReturnType<typeof cue>;
export const filters = ["全部", "待校对", "已关闭", "无台词"] as const;
export type CueFilter = (typeof filters)[number];
export function matches(row: Cue, query: string, filter: CueFilter) {
  if (query && !row.text.includes(query)) return false;
  switch (filter) {
    case "待校对":
      return row.warnings.length > 0;
    case "已关闭":
      return !row.enabled;
    case "无台词":
      return row.count === 0;
    default:
      return true;
  }
}

export interface DialoguePreview extends DialogueChange {
  count: number;
  row: Cue;
}

// Count the prospective changes without allocating an array for every
// occurrence or expanding a large pasted replacement on each keypress.
export function replacements(rows: Cue[], query: string, replacement: string): DialoguePreview[] {
  if (!query || query === replacement) return [];
  const error = "替换后的台词过长，请缩短替换文字或缩小查找范围。";
  const encoder = new TextEncoder();
  let remaining = MAX_MANIFEST;
  const changes: DialoguePreview[] = [];
  for (const row of rows) {
    const before = row.text;
    let at = before.indexOf(query),
      count = 0;
    if (at < 0) continue;
    while (at >= 0) {
      count++;
      at = before.indexOf(query, at + query.length);
    }
    if (before.length + (replacement.length - query.length) * count > remaining) throw Error(error);
    // A callback keeps "$&" and similar text literal.
    const after = before.replaceAll(query, () => replacement);
    remaining -= encoder.encode(after).length;
    if (remaining < 0) throw Error(error);
    changes.push({ id: row.id, before, after, count, row });
  }
  return changes;
}
