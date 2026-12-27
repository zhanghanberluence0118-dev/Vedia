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
