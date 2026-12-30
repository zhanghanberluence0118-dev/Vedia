/// <reference lib="es2022.intl" />
import type { Cue, DialoguePreview } from "./subtitles";

const count = (s: string) => Array.from(s.replace(/\s/g, "")).length;
const strong = /[。！？!?；;：:，,、…]$/u;
const opening = /[《〈「『（(“‘【\[{]$/u;
const closing = /^[》〉」』）)”’】\]}。！？!?；;：:，,、….%％]/u;
let words: Intl.Segmenter | undefined;

// Offer exactly one line feed, preserving every original character and any
// hand-set line breaks. A suggestion must pass the editor's own line limit.
export function suggestBreak(text: string): string | null {
  if (text.length > 512 || /[\r\n]/.test(text)) return null;
  const n = count(text);
  if (n <= 16 || n > 32) return null;
  const boundaries = new Set<number>();
  if (typeof Intl.Segmenter === "function") {
    words ??= new Intl.Segmenter("zh", { granularity: "word" });
    for (const part of words.segment(text)) boundaries.add(part.index);
  } else {
    // On older WebViews prefer skipping a phrase over splitting a word.
    for (let i = 1; i < text.length; i++)
      if (strong.test(text[i - 1]) || /\s/u.test(text[i - 1])) boundaries.add(i);
  }
  let best = Infinity,
    at = 0;
  for (const index of boundaries) {
    if (!index || /\s/u.test(text[index])) continue;
    const left = text.slice(0, index).trimEnd();
    const right = text.slice(index);
    if (opening.test(left) || closing.test(right)) continue;
    const first = count(left),
      second = n - first;
    if (!first || !second || Math.max(first, second) > 16) continue;
    const score = Math.abs(first - second) - (strong.test(left) ? 6 : 0);
    if (score < best) {
      best = score;
      at = index;
    }
  }
  return at ? text.slice(0, at) + "\n" + text.slice(at) : null;
}
export function lineBreaks(rows: Cue[]): DialoguePreview[] {
  return rows.flatMap((row) => {
    if (!row.enabled || row.count <= 16 || row.count > 32) return [];
    const after = suggestBreak(row.text);
    return after ? [{ row, id: row.id, before: row.text, after, count: 1 }] : [];
  });
}
