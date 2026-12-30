/// <reference lib="es2022.intl" />
import type { AssembledShot } from "../types/vedia";
import type { WorkbenchCommand } from "./commands";
import { shortcutText } from "./keys";
import { spellingScore } from "./commandSpellings";
import { normalizePositionInput, parsePosition } from "./time";

export interface SearchCommand {
  command: WorkbenchCommand;
  label: string;
  group: string;
  aliases: string;
  keys?: string;
  disabled?: string;
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase();
const normalize = (s: string) => fold(s).trim();
const terms = (s: string) => normalize(s).split(/\s+/).filter(Boolean);

// Mac symbols, written key names and the other platform's equivalents all
// refer to the same action. A shortcut lookup does not change key handling.
function chord(text: string) {
  let key = text.replaceAll("−", "-");
  if (!key || key.length > 44) return;
  let modifiers = 0;
  while (true) {
    const part = /^(command|control|cmd|ctrl|⌘|⌃|option|opt|alt|⌥|shift|⇧)[+-]?/.exec(key);
    if (!part) break;
    const bit = /^(shift|⇧)$/.test(part[1]) ? 4 : /^(option|opt|alt|⌥)$/.test(part[1]) ? 2 : 1;
    if (modifiers & bit) return;
    modifiers |= bit;
    key = key.slice(part[0].length);
  }
  if (!key) return;
  if (/^(space|spacebar|空格键)$/.test(key)) key = "空格";
  if (/^(backspace|del|退格|⌫)$/.test(key)) key = "delete";
  if (/^(arrow)?left$/.test(key)) key = "←";
  if (/^(arrow)?right$/.test(key)) key = "→";
  if (modifiers === 4 && key === "/") return "0?";
  return modifiers + key;
}

export function searchCommands<T extends SearchCommand>(
  commands: T[],
  input: string,
  recent: WorkbenchCommand[],
  shortcuts: boolean,
) {
  const tokens = terms(input);
  const key = tokens.join("");
  const shortcut = chord(key);
  const matches = commands.flatMap((item) => {
    if (shortcuts && !item.keys) return [];
    const index = recent.indexOf(item.command);
    const frequent = index >= 0 && !item.disabled && !shortcuts;
    if (!key) return [{ item, score: frequent ? 10 - index : 0, recent: frequent }];
    const label = normalize(item.label);
    const keys = item.keys ? normalize(shortcutText(item.keys)) : "";
    const field = normalize([item.label, item.group, item.aliases, item.keys, keys].join(" "));
    const byKey =
      !!item.keys && !!shortcut && shortcut === chord(normalize(item.keys).replace(/\s/g, ""));
    const spelling = spellingScore(item.command, key);
    const contains = tokens.every((token) => field.includes(token));
    if (!byKey && !spelling && !contains) return [];

    let score = Math.max(spelling, normalize(item.group).includes(key) ? 1 : 2);
    if (label === key) score = 7;
    else if (byKey) score = 6;
    else if (label.startsWith(key)) score = 5;
    else if (label.includes(key)) score = 4;
    else if (terms(item.aliases).includes(key)) score = 3;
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

let graphemes: Intl.Segmenter | undefined;

// Keep the original spelling around the most specific search term. This
// runs for visible rows only. A ligature or combining accent can change the
// number of code units before a hit, so map the folded offsets back first.
export function shotMatch(source: string, query: string) {
  const pattern = normalize(query).replace(/^#/, "").trim();
  if (!pattern || /^\d+$/.test(pattern)) return null;
  const folded = fold(source);
  const match = terms(pattern)
    .sort((a, b) => b.length - a.length)
    .find((term) => folded.includes(term));
  if (!match) return null;
  let start = folded.indexOf(match);
  let end = start + match.length;
  if (source.length !== folded.length || fold(source.slice(start, end)) !== match) {
    const prefix = (length: number) => {
      let low = 0,
        high = source.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (fold(source.slice(0, mid)).length < length) low = mid + 1;
        else high = mid;
      }
      return low;
    };
    start = prefix(start + 1) - 1;
    end = prefix(end);
  }
  if (typeof Intl.Segmenter === "function") {
    graphemes ??= new Intl.Segmenter("zh", { granularity: "grapheme" });
    const segments = graphemes.segment(source);
    start = segments.containing(start)?.index ?? start;
    const last = segments.containing(end - 1);
    if (last) end = last.index + last.segment.length;
  }
  return { before: source.slice(0, start), hit: source.slice(start, end), after: source.slice(end) };
}
