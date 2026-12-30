import type { Cue, DialogueChange } from "./subtitles";
import { frameUs } from "./time";

interface TimeRange {
  startMs: number;
  endMs: number;
}
interface Entry {
  index: number;
  range: TimeRange | null;
  text: string;
}
export interface Alignment extends Entry {
  row?: Cue;
  change?: DialogueChange;
  state: "准确" | "需确认" | "跳过";
  reason: string;
}

export function decodeSrt(bytes: Uint8Array) {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("无效的字幕文件");
  return text;
}

const stamp = /^(\d+):([0-5]\d):([0-5]\d)[,.](\d{3})$/;
function millis(source: string) {
  const match = stamp.exec(source.trim());
  if (!match) return NaN;
  const [, h, m, s, ms] = match.map(Number);
  const t = ((h * 60 + m) * 60 + s) * 1000 + ms;
  return Number.isSafeInteger(t) ? t : NaN;
}

// The native exporter trims each line and omits empty lines inside a cue.
function canonical(text: string) {
  return text
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

export function parseSrt(source: string): Entry[] {
  const input = source
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!input) return [];
  // A file small enough to import can still contain millions of mostly
  // empty fragments. Reject it before allocating an object per fragment.
  const maxBlocks = 100_000;
  const blocks = input.split(/\n(?:[ \t]*\n)+/, maxBlocks + 1);
  if (blocks.length > maxBlocks) throw Error("字幕超过 10 万条，请分段校对。");
  return blocks.map((block, index) => {
    if (block.length > 65536) throw Error("第 " + (index + 1) + " 条字幕异常长，请检查条目间的空行。");
    const lines = block.split("\n");
    const pos = /^\d+$/.test(lines[0].trim()) ? 1 : 0;
    const time = (lines[pos] ?? "").split("-->");
    const startMs = millis(time[0] ?? ""),
      endMs = millis(time[1] ?? "");
    const text = canonical(lines.slice(pos + 1).join("\n"));
    // A second timestamp without a separator could otherwise be pasted as dialogue.
    const valid = time.length === 2 && endMs > startMs && !text.includes("-->") && !text.includes("\0");
    return { index, range: valid ? { startMs, endMs } : null, text: valid ? text : block };
  });
}

// Match both ends against Vedia's millisecond-floor SRT clock. Shot numbers
// and file order are deliberately ignored: hidden or empty shots are omitted.
const ms = (us: number) => Math.floor(us / 1000);
function candidates(rows: Cue[], { startMs, endMs }: TimeRange, margin: number) {
  let lo = 0,
    hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ms(rows[mid].start) < startMs - margin) lo = mid + 1;
    else hi = mid;
  }
  const hits: Cue[] = [];
  for (let i = lo; i < rows.length && ms(rows[i].start) <= startMs + margin; i++) {
    if (Math.abs(ms(rows[i].end) - endMs) <= margin) hits.push(rows[i]);
  }
  return hits;
}

function alignWithClock(source: string, rows: Cue[], fps: string): Alignment[] {
  const margin = Math.ceil(frameUs(fps) / 1000);
  const claims = new Map<string, number>();
  const entries = parseSrt(source).map((entry) => {
    const hits = entry.range ? candidates(rows, entry.range, margin) : [];
    for (const row of hits) claims.set(row.id, (claims.get(row.id) ?? 0) + 1);
    return { entry, hits };
  });
  return entries.map(({ entry, hits }): Alignment => {
    const { range, text } = entry;
    const row = hits.length === 1 ? hits[0] : undefined;
    const skip = (reason: string): Alignment => ({ ...entry, row, state: "跳过", reason });
    if (!range) return skip("时间码或分段格式错误");
    if (hits.length > 1) return skip("匹配到多个镜头");
    if (!row) return skip("时间与单镜不符");
    if (claims.get(row.id) !== 1) return skip("多条字幕对应同一镜头");
    if (!text) return skip("校对稿为空");
    if (text === canonical(row.text)) return skip("台词未变化");
    const reasons: string[] = [];
    if (ms(row.start) !== range.startMs || ms(row.end) !== range.endMs) reasons.push("时间有偏移");
    if (!row.enabled) reasons.push("字幕已关闭");
    if (!row.count) reasons.push("原台词为空");
    if (/<[^<>]+>|\{\\[^{}]+\}|&(?:\w+|#\d+);/.test(text)) reasons.push("含格式标记");
    if (text.includes("\uFFFD")) reasons.push("可能乱码");
    return {
      ...entry,
      row,
      change: { id: row.id, before: row.text, after: text },
      state: reasons.length ? "需确认" : "准确",
      reason: reasons.join(" · ") || "起止时间一致",
    };
  });
}

export type SubtitleRange = { startUs: number; endUs: number };

// A review export clips captions to the marked output and shifts the origin
// *before* dropping microseconds. Never infer that clock from the file itself.
// The editor keeps one dialogue per full shot. Changes to its visible fragment
// must therefore be explicitly approved even when the timestamps match.
export function alignSrt(source: string, rows: Cue[], fps: string, range?: SubtitleRange): Alignment[] {
  if (!range) return alignWithClock(source, rows, fps);
  const { startUs, endUs } = range;
  if (
    !Number.isSafeInteger(startUs) ||
    !Number.isSafeInteger(endUs) ||
    startUs < 0 ||
    endUs <= startUs ||
    endUs > (rows[rows.length - 1]?.end ?? 0)
  )
    throw Error("选段已失效，请重新标记入出点。");
  const targets = new Map<string, Cue>();
  const excerpt: Cue[] = [];
  for (const row of rows) {
    const start = Math.max(row.start, startUs),
      end = Math.min(row.end, endUs);
    if (start >= end) continue;
    targets.set(row.id, row);
    excerpt.push({ ...row, start: start - startUs, end: end - startUs });
  }
  return alignWithClock(source, excerpt, fps).map((item) => {
    if (!item.row) return item;
    const row = targets.get(item.row.id)!;
    if (!item.change || (row.start >= startUs && row.end <= endUs)) return { ...item, row };
    const reason = "选段只含部分画面，回填将修改整镜台词";
    return {
      ...item,
      row,
      state: "需确认",
      reason: item.state === "准确" ? reason : reason + " · " + item.reason,
    };
  });
}
