export function formatTimecode(us: number): string {
  const safe = Math.max(0, Math.round(us));
  const totalMs = Math.floor(safe / 1000);
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const millis = String(totalMs % 1000).padStart(3, "0");
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${millis}`;
}

export function formatSec(us: number): string {
  return `${(Math.max(0, us) / 1_000_000).toFixed(1)}s`;
}

export function uid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const rates = new Map([
  ["23.976", "24000/1001"],
  ["29.97", "30000/1001"],
  ["59.94", "60000/1001"],
]);
export function projectRate(fps: string) {
  const key = fps.trim();
  return rates.get(key) ?? (/^\d+$/.test(key) ? key + "/1" : key);
}
export function frameUs(fps: string) {
  const [n, d = 1] = projectRate(fps).split("/").map(Number);
  return n > 0 && d > 0 ? (1e6 * d) / n : 40000;
}
// Compensate when an integer-microsecond tie rounds just below half a frame.
// This agrees with integer division in the native export clock.
export function nearestFrame(microseconds: number, duration: number) {
  const frames = microseconds / duration;
  return Math.round(frames + Math.abs(frames) * Number.EPSILON);
}
// Semicolon timecode skips frame numbers at the start of nine minutes out
// of every ten. The media clock remains a continuous integer frame count.
export function parseDropTimecode(input: string, fps: string): number | null {
  const rate = projectRate(fps);
  const nominal = rate === "30000/1001" ? 30 : rate === "60000/1001" ? 60 : 0;
  if (!nominal || !/^\d{1,2}:\d{2}:\d{2};\d{2}$/.test(input)) return null;
  const [h, m, s, f] = input.split(/[:;]/).map(Number);
  if (h >= 24 || m >= 60 || s >= 60 || f >= nominal) return null;
  const minutes = h * 60 + m;
  const drop = nominal / 15;
  if (minutes % 10 && !s && f < drop) return null;
  return (minutes * 60 + s) * nominal + f - (minutes - Math.floor(minutes / 10)) * drop;
}

export function formatDropTimecode(timeUs: number, fps: string): string | null {
  const rate = projectRate(fps);
  const nominal = rate === "30000/1001" ? 30 : rate === "60000/1001" ? 60 : 0;
  if (!nominal || !Number.isSafeInteger(timeUs) || timeUs < 0) return null;
  const index = nearestFrame(timeUs, frameUs(rate));
  const drop = nominal / 15;
  const minute = 60 * nominal - drop;
  const block = 10 * minute + drop;
  if (index >= 144 * block) return null;
  const tens = Math.floor(index / block);
  const rest = index % block;
  const shortMinutes = Math.max(0, Math.floor((rest - drop) / minute));
  const label = index + (tens * 9 + shortMinutes) * drop;
  const seconds = Math.floor(label / nominal);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(":") +
    ";" +
    pad(label % nominal)
  );
}

export function normalizePositionInput(text: string) {
  // Accept a CJK keyboard's full-width digits and punctuation. Avoid a broad
  // Unicode fold that could interpret superscripts as whole digits.
  return text
    .trim()
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replaceAll("。", ".")
    .replaceAll("−", "-")
    .toLowerCase();
}

export function parsePosition(
  text: string,
  fps: string,
  currentUs: number,
  endUs?: number,
): number | null {
  const t = normalizePositionInput(text);
  // The exact end is exclusive and may lie between frame boundaries. Pasting
  // the displayed end back should not fail or move the playhead a frame.
  if (endUs != null && t === formatTimecode(endUs)) return endUs;
  const relative = /^[+-]/.test(t);
  const value = t.replace(/^[+-]/, "");
  const frame = frameUs(fps);
  const nominal = Math.round(1e6 / frame);
  let frames: number;
  if (value.includes(";")) {
    const index = parseDropTimecode(value, fps);
    if (index == null || relative) return null;
    frames = index;
  } else if (/^\d+f$/.test(value)) {
    frames = Number(value.slice(0, -1));
  } else if (/^\d+:\d\d:\d\d:\d\d$/.test(value)) {
    const [h, m, s, f] = value.split(":").map(Number);
    if (m >= 60 || s >= 60 || f >= nominal) return null;
    frames = ((h * 60 + m) * 60 + s) * nominal + f;
  } else {
    if (!/^(\d+:){0,2}\d+(\.\d{1,6})?$/.test(value)) return null;
    const parts = value.split(":").map(Number);
    if (parts.slice(1).some((p) => p >= 60)) return null;
    frames = nearestFrame(Math.round(parts.reduce((seconds, n) => seconds * 60 + n, 0) * 1e6), frame);
  }
  const time = Math.round(
    ((relative ? nearestFrame(currentUs, frame) : 0) + (t.startsWith("-") ? -1 : 1) * frames) * frame,
  );
  return Number.isSafeInteger(time) ? time : null;
}
