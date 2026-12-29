import type { Scene } from "../types/vedia";
import { parseStoryboardScript } from "./api";
import { shotLength } from "./cuts";
import { addStoryboardRow } from "./storyboardRow";

export type ScriptMode = "auto" | "dialogue";
export interface Storyboard {
  scenes: Scene[];
  count: number;
  duration: number;
  notices: string[];
}

const columns = {
  scene: ["场次", "场", "场景", "scene"],
  title: ["镜头", "镜号", "镜头号", "镜头名称", "shot", "shotid", "shotnumber", "title"],
  picture: [
    "画面描述",
    "画面",
    "描述",
    "景别与画面",
    "picture",
    "visual",
    "description",
    "picturedescription",
  ],
  dialogue: ["台词", "对白", "旁白", "台词文本", "dialogue", "dialog", "text", "dialoguetext"],
  enabled: ["字幕", "启用字幕", "字幕开关", "subtitleenabled", "subtitles"],
  start: ["入点", "开始时间", "in", "start", "timein"],
  end: ["出点", "结束时间", "out", "end", "timeout"],
  duration: ["时长", "时长(秒)", "时长(s)", "秒数", "duration", "duration(s)"],
};
type Column = keyof typeof columns;
type Row = { fields: string[]; line: number };
const aliases = new Map<string, Column>();
for (const name of Object.keys(columns) as Column[])
  for (const alias of columns[name]) aliases.set(alias, name);

function problem(line: number, message: string): never {
  throw new Error("第 " + line + " 行，" + message + "。");
}

function* markdown(text: string): Generator<Row> {
  let line = 0;
  for (const part of text.split("\n")) {
    line++;
    const row = part.trim();
    if (!row || /^\|[|:\s-]*$/.test(row)) continue;
    // Escaped pipes stay in the cell. NUL is rejected on input.
    const fields = row
      .replace(/\\\|/g, "\0")
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.replaceAll("\0", "|").trim());
    yield { fields, line };
  }
}

// A quoted field may span several physical lines. Keep its opening line for diagnostics.
function* delimited(text: string, separator: string): Generator<Row> {
  let line = 1;
  let pos = 0;
  while (pos < text.length) {
    const start = line;
    const fields: string[] = [];
    for (;;) {
      const first = pos;
      if (text[pos] === '"') {
        pos++;
        while (pos < text.length) {
          if (text[pos] === '"' && text[pos + 1] === '"') {
            pos += 2;
            continue;
          }
          if (text[pos] === '"') break;
          if (text[pos] === "\n") line++;
          pos++;
        }
        if (pos === text.length) problem(start, "双引号没有闭合");
        fields.push(
          text
            .slice(first + 1, pos)
            .replace(/""/g, '"')
            .trim(),
        );
        pos++;
        while (text[pos] === " ") pos++;
        if (pos < text.length && text[pos] !== separator && text[pos] !== "\n")
          problem(start, "引号后有多余文字，字段中的双引号请写两次");
      } else {
        while (pos < text.length && text[pos] !== separator && text[pos] !== "\n") pos++;
        fields.push(text.slice(first, pos).trim());
      }
      if (text[pos] !== separator) break;
      pos++;
    }
    if (fields.some(Boolean)) yield { fields, line: start };
    line++;
    pos++;
  }
}

function clock(value: string, line: number) {
  const input = value
    .toLowerCase()
    .replace(",", ".")
    .replace(/\s*(秒|s)$/, "");
  if (!/^(?:\d+:){0,2}\d+(?:\.\d{1,6})?$/.test(input)) problem(line, "时间请写成秒数或 00:00:03.500");
  const parts = input.split(":").map(Number);
  if (parts.slice(1).some((n) => n >= 60)) problem(line, "请检查时间中的分、秒");
  const micros = Math.round(parts.reduce((s, n) => s * 60 + n, 0) * 1e6);
  if (!Number.isSafeInteger(micros)) problem(line, "时间超出范围");
  return micros;
}

function subtitles(value: string, line: number) {
  if (!value) return undefined;
  if (/^(开|是|开启|true|1|on|yes)$/i.test(value)) return true;
  if (/^(关|否|关闭|false|0|off|no)$/i.test(value)) return false;
  problem(line, "字幕开关请填「开」或「关」，字幕文字请放在台词列");
}

function namedTable(text: string, notices: string[]): Scene[] | undefined {
  const first = text.trimStart().split("\n", 1)[0];
  if (!first.includes("\t") && !first.startsWith("|") && !first.includes(",")) return;
  const pipe = first.startsWith("|");
  const separator = first.includes("\t") ? "\t" : ",";
  const names = (v: string) =>
    aliases.get(
      v
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[\s_-]+/g, ""),
    );
  // Unheaded text stays on the positional importer, even if it contains unmatched quotes.
  const candidates = first.split(pipe ? "|" : separator).map((v) => names(v.replace(/^"|"$/g, "")));
  const matched = candidates.filter(Boolean).length;
  if (matched < 2 || (matched === 2 && !candidates[pipe ? 1 : 0] && !candidates[pipe ? 2 : 1])) return;
  const records = pipe ? markdown(text) : delimited(text, separator);
  const header = records.next().value as Row | undefined;
  if (!header) return;
  const columns = new Map<Column, number>();
  const ignored: number[] = [];
  header.fields.forEach((title, i) => {
    const key = names(title);
    if (!key) ignored.push(i);
    else if (columns.has(key)) problem(header.line, "表头「" + title + "」重复");
    else columns.set(key, i);
  });
  if (columns.size < 2) return;
  if (!columns.has("title") && !columns.has("picture") && !columns.has("dialogue"))
    problem(header.line, "请添加镜头、画面描述或台词列");
  const ordered =
    Array.from(columns.keys()).join(",") === "scene,title,picture,dialogue" && !ignored.length;
  const scenes: Scene[] = [];
  let current = "第 1 场";
  let skipped = false;
  let short = false;
  let endTime = 0;
  let gaps = false;
  for (const { fields, line } of records) {
    if (fields.length === 1 && fields[0].startsWith("#")) {
      current = fields[0].replace(/^#+/, "").trim() || current;
      continue;
    }
    // Mixed Markdown / CSV / TSV scripts remain valid in the original column order.
    if (ordered && fields.length === 1) return;
    if (fields.length > header.fields.length && fields.slice(header.fields.length).some(Boolean))
      problem(
        line,
        pipe ? "列数多于表头，文字中的竖线请写成 \\|" : "列数多于表头，含分隔符的文字请用双引号括起",
      );
    const read = (name: Column) => fields[columns.get(name) ?? -1] ?? "";
    if (ignored.some((i) => fields[i])) skipped = true;
    current = read("scene") || current;
    const duration = read("duration");
    const start = read("start"),
      end = read("end");
    if (!read("title") && !read("picture") && !read("dialogue") && !duration && !start && !end)
      continue;
    if (!duration && !!start !== !!end) problem(line, "请同时填写入点和出点，或单独填写时长");
    let us = duration ? clock(duration, line) : undefined;
    if (start && end) {
      const a = clock(start, line),
        b = clock(end, line);
      if (us !== undefined && b - a !== us) problem(line, "时长与入点、出点不一致");
      if (a !== endTime) gaps = true;
      us = b - a;
    }
    if (us !== undefined && us <= 0) problem(line, "时长须大于零，出点须晚于入点");
    if (us !== undefined && us < 500_000) short = true;
    endTime += us ?? 3_000_000;
    if (!Number.isSafeInteger(endTime)) problem(line, "总时长超出范围");
    addStoryboardRow(
      scenes,
      current,
      read("title"),
      read("picture"),
      read("dialogue"),
      us,
      subtitles(read("enabled"), line),
    );
  }
  if (skipped)
    notices.push(
      header.fields.includes("选用画面") ? "选片和备注需打开工程包恢复。" : "已跳过未识别的列。",
    );
  if (gaps) notices.push("按表格顺序紧贴排列，只取每镜时长。");
  if (short) notices.push("不足 0.5 秒的空镜按 0.5 秒占位。");
  return scenes;
}

const maxSize = 4 * 1024 * 1024;
export async function readScriptFile(file: File) {
  if (!/\.(csv|tsv|txt|md|markdown)$/i.test(file.name))
    throw new Error("请选择 CSV、TSV、TXT 或 Markdown。Excel 请先另存为 CSV。");
  if (file.size > maxSize) throw new Error("文件超过 4 MB，请分段导入。");
  const buffer = new Uint8Array(await file.arrayBuffer());
  const encoding =
    buffer[0] === 255 && buffer[1] === 254
      ? "utf-16le"
      : buffer[0] === 254 && buffer[1] === 255
        ? "utf-16be"
        : "utf-8";
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(buffer);
  } catch {
    throw new Error("无法识别文件编码，请另存为 UTF-8 后再打开。");
  }
  if (!text.trim()) throw new Error("文件没有分镜内容。");
  return text;
}

export async function parseScript(input: string, mode: ScriptMode): Promise<Storyboard> {
  if (input.length > maxSize || new TextEncoder().encode(input).length > maxSize)
    throw new Error("文字超过 4 MB，请分段导入。");
  if (input.includes("\u0000")) throw new Error("文件不是纯文本，请另存为 UTF-8 文本或 CSV。");
  const text = input.replace(/^\ufeff+/, "").replace(/\r\n?/g, "\n");
  if ((text.match(/\n/g)?.length ?? 0) >= 50_000) throw new Error("超过 50,000 行，请分段导入。");
  const notices: string[] = [];
  let scenes: Scene[] = [];
  if (mode === "dialogue") {
    for (const line of text.split("\n")) {
      if (line.trim()) addStoryboardRow(scenes, "第 1 场", "", "", line.trim());
    }
  } else {
    scenes = namedTable(text, notices) ?? (await parseStoryboardScript(text));
  }
  let count = 0,
    duration = 0;
  for (const scene of scenes) {
    count += scene.shots.length;
    for (const shot of scene.shots) duration += shotLength(shot);
  }
  if (!count) throw new Error("还没有可导入的镜头，请检查表头和分隔符。");
  if (!Number.isSafeInteger(duration)) throw new Error("总时长超出范围。");
  return { scenes, count, duration, notices };
}
