import { assembleEpisode } from "../store/useWorkbenchStore";
import type { AssembledShot, Project, Scene } from "../types/vedia";
import { locateMark } from "./director";
import { uid } from "./time";

// Match Rust str::trim, including U+0085 and excluding U+FEFF. A BOM is
// consumed at the start of the script and by the CSV reader.
const whitespace = /\p{White_Space}/u;
function trim(value: string) {
  let first = 0;
  let end = value.length;
  while (first < end && whitespace.test(value[first])) first++;
  while (end > first && whitespace.test(value[end - 1])) end--;
  return value.slice(first, end);
}

const headings = new Set([
  "场",
  "场次",
  "场景",
  "镜头",
  "镜号",
  "画面",
  "画面描述",
  "台词",
  "对白",
  "旁白",
]);

// The desktop importer reads one physical line at a time. Quotes start
// fields only immediately after the delimiter. Two quotes encode one.
function csvColumns(line: string) {
  const fields: string[] = [];
  let value = "";
  let quoted = false;
  let first = true;
  let start = line.startsWith("\ufeff") ? 1 : 0;
  while (line[start] === "\r") start++;
  for (let i = start; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (line[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = false;
    } else if (c === ",") {
      fields.push(trim(value));
      value = "";
      first = true;
      continue;
    } else if (c === "\r") break;
    else if (first && c === '"') quoted = true;
    else value += c;
    first = false;
  }
  fields.push(trim(value));
  return fields;
}

function columns(line: string, text: string) {
  if (text.length >= 2 && text.startsWith("|") && text.endsWith("|"))
    return text.slice(1, -1).split("|").map(trim);
  if (line.includes("\t")) return line.split("\t").map(trim);
  return text.includes(",") ? csvColumns(text) : [text];
}

/** Keep scene grouping and empty cells in sync with project_io::parse_script_into_scenes. */
export function parseBrowserStoryboard(input: string): Scene[] {
  const scenes: Scene[] = [];
  let current = "第 1 场";
  for (const line of input.replace(/^\ufeff+/, "").split("\n")) {
    const text = trim(line);
    if (!text || /^\|[|:\p{White_Space}-]*$/u.test(text)) continue;
    if (text.startsWith("#")) {
      current = trim(text.replace(/^#+/, "")) || current;
      continue;
    }
    const row = columns(line, text);
    if (row.every((c) => !c) || (row.length > 1 && row.every((c) => headings.has(c)))) continue;
    let title = "",
      description = "",
      dialogue = "";
    if (row.length === 1) dialogue = row[0];
    else if (row.length === 2) [description, dialogue] = row;
    else if (row.length === 3) [title, description, dialogue] = row;
    else {
      current = row[0] || current;
      title = row[1];
      description = row[2];
      dialogue = trim(row.slice(3).join(","));
    }
    let scene = scenes[scenes.length - 1];
    if (scene?.title !== current) {
      scene = { id: uid(), number: scenes.length + 1, title: current, shots: [] };
      scenes.push(scene);
    }
    const number = scene.shots.length + 1;
    scene.shots.push({
      id: uid(),
      number,
      title: title || "镜头 " + number,
      picture_description: description,
      dialogue_text: dialogue,
      subtitle_enabled: !!dialogue,
      fallback_duration_us: 3_000_000,
      picture_takes: [],
      active_picture_id: null,
      voice_takes: [],
      active_voice_id: null,
    });
  }
  return scenes;
}

type DocumentKind = "srt" | "csv" | "retakes";

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

// timeutil::srt_timestamp truncates each absolute boundary to milliseconds.
function timestamp(us: number) {
  const ms = Math.floor(Math.max(0, us) / 1000);
  const hms = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60];
  return (
    hms.map((n) => String(n).padStart(2, "0")).join(":") + "," + String(ms % 1000).padStart(3, "0")
  );
}

export function subtitles(shots: AssembledShot[], range?: { startUs: number; endUs: number }) {
  const origin = range?.startUs ?? 0;
  const limit = range?.endUs ?? Infinity;
  const cues: string[] = [];
  for (const shot of shots) {
    if (!shot.subtitle_enabled) continue;
    const dialogue = shot.dialogue_text.split("\n").map(trim).filter(Boolean).join("\n");
    if (!dialogue) continue;
    // Excerpt captions are clipped on both sides and start at the output's
    // zero, not at the original position in the episode.
    const head = Math.max(origin, shot.timeline_start_us);
    const tail = Math.min(limit, shot.timeline_start_us + shot.duration_us);
    if (tail <= head) continue;
    const from = timestamp(head - origin);
    const to = timestamp(tail - origin);
    cues.push(cues.length + 1 + "\n" + from + " --> " + to + "\n" + dialogue + "\n\n");
  }
  if (!cues.length) fail("no_subtitles", "本集没有启用字幕的非空台词。");
  return new Blob([cues.join("")], { type: "application/x-subrip;charset=utf-8" });
}

function csvCell(text: string) {
  const value = trim(text);
  const safe = /^[=+\-@]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

const shotHeader = "场次,镜头,入点,出点,画面描述,台词,字幕,选用画面,画面备注,选用配音,配音备注";
const retakeHeader =
  "集,场次,镜头,本集参考时间,复核状态,问题类型,补镜要求,当前画面,当前配音,画面描述,台词";

/** Byte-compatible with the desktop document exporter. Never touch the source project. */
export function renderBrowserDocument(project: Project, kind: DocumentKind): Blob {
  if (kind !== "srt" && kind !== "csv" && kind !== "retakes")
    fail("invalid_output", "请使用与导出类型一致的扩展名。");
  const shots = assembleEpisode(project);
  if (!shots.length) fail("empty_episode", "本集没有镜头。");
  if (kind === "srt") return subtitles(shots);
  const ep = project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  const lines = [kind === "csv" ? shotHeader : retakeHeader];
  const add = (...fields: string[]) => lines.push(fields.map(csvCell).join(","));
  let i = 0;
  for (const scene of ep.scenes) {
    for (const shot of scene.shots) {
      const item = shots[i++];
      const picture = item.picture_asset?.file_name ?? "";
      const voice = item.voice_asset?.file_name ?? "";
      if (kind === "csv") {
        add(
          scene.title,
          shot.title,
          timestamp(item.timeline_start_us),
          timestamp(item.timeline_start_us + item.duration_us),
          shot.picture_description,
          shot.dialogue_text,
          shot.subtitle_enabled ? "开" : "关",
          picture,
          item.picture_take?.note ?? "",
          voice,
          item.voice_take?.note ?? "",
        );
        continue;
      }
      const marks = item.review_marks
        .filter((m) => m.redo && !m.resolved)
        .map((m) => locateMark(item, m))
        .sort((a, b) => a.time - b.time);
      for (const { time, reason, mark } of marks) {
        add(
          ep.title,
          scene.title,
          shot.title,
          timestamp(time),
          reason ? "待复核 · " + reason : "待补镜",
          mark.category,
          mark.text,
          picture,
          voice,
          shot.picture_description,
          shot.dialogue_text,
        );
      }
    }
  }
  if (kind === "retakes" && lines.length === 1) fail("empty_retakes", "本集没有待补镜的批注。");
  return new Blob(["\ufeff", lines.join("\n"), "\n"], { type: "text/csv;charset=utf-8" });
}
