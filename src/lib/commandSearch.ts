import type { AssembledShot } from "../types/vedia";
import type { WorkbenchCommand } from "./commands";
import { shortcutText } from "./keys";
import { normalizePositionInput, parsePosition } from "./time";

export interface SearchCommand {
  command: WorkbenchCommand;
  label: string;
  group: string;
  aliases: string;
  keys?: string;
  disabled?: string;
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().trim();
const terms = (s: string) => normalize(s).split(/\s+/).filter(Boolean);

export function searchCommands<T extends SearchCommand>(
  commands: T[],
  input: string,
  recent: WorkbenchCommand[],
  shortcuts: boolean,
) {
  const tokens = terms(input);
  const key = normalize(input).replace(/\s/g, "");
  const matches = commands.flatMap((item) => {
    if (shortcuts && !item.keys) return [];
    const index = recent.indexOf(item.command);
    const frequent = index >= 0 && !item.disabled && !shortcuts;
    if (!key) return [{ item, score: frequent ? 10 - index : 0, recent: frequent }];
    const label = normalize(item.label);
    const keys = item.keys ? normalize(shortcutText(item.keys)) : "";
    const field = normalize([item.label, item.group, item.aliases, item.keys, keys].join(" "));
    const shortcut = key === keys || key === normalize(item.keys ?? "");
    if (!shortcut && !tokens.every((token) => field.includes(token))) return [];
    const score =
      label === key
        ? 7
        : shortcut
          ? 6
          : label.startsWith(key)
            ? 5
            : label.includes(key)
              ? 4
              : terms(item.aliases).includes(key)
                ? 3
                : normalize(item.group).includes(key)
                  ? 1
                  : 2;
    return [{ item, score, recent: false }];
  });
  return matches.sort((a, b) => b.score - a.score);
}

export function searchPosition(input: string, fps: string, current: number, end: number) {
  const query = normalizePositionInput(input);
  const explicit = query.startsWith("@");
  const text = explicit ? query.slice(1).trim() : query;
  if (!explicit && !/^[+\-\d]/.test(text)) return null;
  const time = parsePosition(text, fps, current, end);
  if (time === null)
    return explicit ? { error: "输入秒数、时间码或帧数，例如 3.2、00:08 或 +5f" } : null;
  if (time < 0 || time > end) return { error: "超出当前分集的时间范围" };
  return { time };
}

// A shot number here is the same one-based position used by the filmstrip.
// Bound both thumbnail creation and DOM work even in a 20,000-shot project.
export function searchShots(shots: AssembledShot[], input: string, limit = 24) {
  const query = normalize(input);
  const explicit = query.startsWith("#");
  const text = explicit ? query.slice(1).trim() : query;
  const tokens = terms(text);
  const hits: { shot: AssembledShot; number: number }[] = [];
  if (!explicit && !text) return { hits, more: false };
  const number = /^\d+$/.test(text) ? Number(text) : undefined;
  if (number !== undefined && number > 0 && number <= shots.length) {
    hits.push({ shot: shots[number - 1], number });
  }
  if (number !== undefined && explicit) return { hits, more: false };
  for (let i = 0; i < shots.length; i++) {
    if (number === i + 1) continue;
    const shot = shots[i];
    if (tokens.length) {
      const field = normalize(shot.title + " " + shot.dialogue_text);
      if (!tokens.every((token) => field.includes(token))) continue;
    }
    if (hits.length >= limit) return { hits, more: true };
    hits.push({ shot, number: i + 1 });
  }
  return { hits, more: false };
}
