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

// Literal, non-overlapping matches. Replacement text such as "$&" stays literal too.
export function replacements(rows: Cue[], query: string, replacement: string) {
  if (!query || query === replacement) return [];
  return rows.flatMap((row) => {
    const parts = row.text.split(query);
    if (parts.length === 1) return [];
    return [
      { id: row.id, before: row.text, after: parts.join(replacement), count: parts.length - 1, row },
    ];
  });
}
