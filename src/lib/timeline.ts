import type { AssembledShot } from "../types/vedia";
import { formatDropTimecode, frameUs, nearestFrame } from "./time";

export function shotAt(shots: AssembledShot[], time: number) {
  let lo = 0,
    hi = shots.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (shots[mid].timeline_start_us <= time) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function rulerPoint(
  shots: AssembledShot[],
  raw: number,
  total: number,
  frame: number,
  zoom: number,
  snap: boolean,
  marks: number[] = [],
) {
  raw = Math.max(0, Math.min(total, raw));
  if (snap && shots.length) {
    const i = shotAt(shots, raw);
    const left = shots[i].timeline_start_us,
      right = shots[i + 1]?.timeline_start_us ?? total;
    const cut = raw - left <= right - raw ? left : right;
    const time = marks.reduce(
      (best, t) => (t <= total && Math.abs(raw - t) < Math.abs(raw - best) ? t : best),
      cut,
    );
    if ((Math.abs(time - raw) * zoom) / 1e6 <= 5) return { time, snap: time === cut ? "切点" : "标记" };
  }
  return { time: Math.min(total, Math.round(nearestFrame(raw, frame) * frame)), snap: "" };
}

export function rulerTime(...args: Parameters<typeof rulerPoint>) {
  return rulerPoint(...args).time;
}

const pad = (n: number) => String(n).padStart(2, "0");

function clock(second: number) {
  const h = Math.floor(second / 3600);
  return (h ? pad(h) + ":" : "") + pad(Math.floor(second / 60) % 60) + ":" + pad(second % 60);
}

function frameLabel(index: number, fps: string, frame: number) {
  const df = formatDropTimecode(Math.round(index * frame), fps);
  if (df) return df.replace(/^00:/, "");
  const nominal = Math.max(1, Math.round(1e6 / frame));
  return clock(Math.floor(index / nominal)) + ":" + pad(index % nominal);
}

// Work in absolute frame indices at editing scale, including at fractional rates.
// This keeps a tick under the same frame after scrolling a long way from zero.
export function timelineTicks(
  total: number,
  zoom: number,
  origin: number,
  width: number,
  fps = "25/1",
) {
  const frame = frameUs(fps);
  const fine = (frame * zoom) / 1e6 >= 5;
  const unit = fine ? frame / 1e6 : 1;
  const spacing = (total >= 3600e6 ? 80 : 56) + (fine ? 20 : 0);
  const intervals = fine
    ? [1, 2, 3, 5, 10, 15, 20, 25, 30]
    : [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const major =
    intervals.find((n) => n * unit * zoom >= spacing) ?? Math.ceil(spacing / zoom / 3600) * 3600;
  const parts = fine ? major : ([10, 5, 4, 2].find((n) => (major * zoom) / n >= 8) ?? 1);
  const step = (major / parts) * unit;
  const start = Math.max(0, Math.floor(origin / (zoom * step)));
  const end = Math.floor(Math.min((origin + width) / zoom, total / 1e6) / step + 1e-7);
  return Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => {
    const index = start + i;
    const label =
      index % parts ? "" : fine ? frameLabel(index, fps, frame) : clock(Math.round(index * step));
    return { t: index * step, label, middle: (2 * index) % parts === 0 };
  });
}

export type TrimEdge = "trim_in_us" | "trim_out_us";

export function trimEdge(shot: AssembledShot, edge: TrimEdge, frames: number, frame: number) {
  const take = shot.picture_take;
  const asset = shot.picture_asset;
  if (!take || !asset || shot.duration_us < 100000) return null;
  const left = edge === "trim_in_us";
  const min = left ? 0 : take.trim_in_us + 100000;
  const max = left ? take.trim_out_us - 100000 : asset.duration_us;
  if (min > max || take[edge] < min || take[edge] > max) return null;

  // The outgoing cut is what moves in the episode, even for an incoming trim.
  // A microsecond tie at fractional rates must agree with the export clock.
  const cut = shot.timeline_start_us + shot.duration_us;
  const direction = left ? -1 : 1;
  const delta = Math.sign(frames) * Math.round(Math.abs(frames) * frame);
  const intended = nearestFrame(cut, frame) + direction * frames;
  const correction = intended - nearestFrame(cut + direction * delta, frame);
  const raw = take[edge] + delta + direction * correction;
  const value = Math.min(max, Math.max(min, raw));
  const offset = value - take[edge];
  return {
    value,
    offset,
    frames: direction * (nearestFrame(cut + direction * offset, frame) - nearestFrame(cut, frame)),
    duration: shot.duration_us + direction * offset,
    limit: raw === value ? "" : left === raw < min ? (left ? "已到片头" : "已到片尾") : "最短 0.1 秒",
  };
}

export function dropPosition(shots: AssembledShot[], time: number, moving: ReadonlySet<string>) {
  const target = shots[shotAt(shots, time)];
  if (!target || moving.has(target.shot_id)) return null;
  const before = time < target.timeline_start_us + target.duration_us / 2;
  return {
    target,
    side: before ? ("before" as const) : ("after" as const),
    at: target.timeline_start_us + (before ? 0 : target.duration_us),
  };
}

export function trackWindow(shots: AssembledShot[], origin: number, width: number, zoom: number) {
  const start = Math.max(0, origin - width / 2);
  const end = origin + width * 1.75;
  const first = shotAt(shots, (start * 1e6) / zoom);
  const last = shotAt(shots, (end * 1e6) / zoom);
  const count = last - first + 1;
  // At overview scale there is no room for individual controls. Draw the lanes
  // in a single pass and hit-test the original shot boundaries on demand.
  const overview = count > Math.max(48, width / 12);
  return { start, end, first, last, overview };
}
