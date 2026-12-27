import type { AssembledShot } from "../types/vedia";
import { nearestFrame } from "./time";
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
export function rulerTime(
  shots: AssembledShot[],
  raw: number,
  total: number,
  frame: number,
  zoom: number,
  snap: boolean,
) {
  if (snap && shots.length) {
    const i = shotAt(shots, raw);
    const left = shots[i].timeline_start_us,
      right = shots[i + 1]?.timeline_start_us ?? total;
    const cut = raw - left <= right - raw ? left : right;
    if ((Math.abs(cut - raw) * zoom) / 1e6 <= 5) return cut;
  }
  return Math.min(total, Math.max(0, Math.round(nearestFrame(raw, frame) * frame)));
}
export function timelineTicks(total: number, zoom: number, origin: number, width: number) {
  const spacing = 50 / zoom;
  const step =
    [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600].find(
      (x) => x >= spacing,
    ) ?? Math.ceil(spacing / 3600) * 3600;
  const start = Math.floor(origin / zoom / step);
  const end = Math.min(Math.ceil((origin + width) / zoom / step), Math.floor(total / 1e6 / step));
  return Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => {
    const t = Math.round((i + start) * step * 10) / 10;
    const sec = ((Math.round(t * 10) % 600) / 10)
      .toFixed(step < 1 ? 1 : 0)
      .padStart(step < 1 ? 4 : 2, "0");
    return { t, label: t < 60 ? t + "s" : Math.floor(t / 60) + ":" + sec };
  });
}
