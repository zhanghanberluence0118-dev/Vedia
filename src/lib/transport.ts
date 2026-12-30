import type { AssembledShot } from "../types/vedia";
import { frameUs, nearestFrame } from "./time";
export type Marks = { startUs?: number; endUs?: number };
export type PlayLoop = { startUs: number; endUs: number; reviewId?: string; marked?: boolean };
export function episodeLength(shots: AssembledShot[]) {
  const last = shots[shots.length - 1];
  return last ? last.timeline_start_us + last.duration_us : 0;
}
export function markFrame(
  marks: Marks,
  edge: "in" | "out",
  t: number,
  total: number,
  fps: string,
): Marks {
  if (!total) return {};
  const frame = frameUs(fps);
  const count = Math.max(1, nearestFrame(total, frame));
  const index = Math.min(count - 1, nearestFrame(t, frame));
  const startUs = Math.max(0, Math.round(index * frame));
  const endUs = index === count - 1 ? total : Math.round((index + 1) * frame);
  if (edge === "in")
    return marks.endUs !== undefined && marks.endUs > startUs
      ? { startUs, endUs: marks.endUs }
      : { startUs };
  return marks.startUs !== undefined && marks.startUs < endUs
    ? { startUs: marks.startUs, endUs }
    : { endUs };
}
export function markedBounds(marks: Marks, total: number) {
  const startUs = marks.startUs ?? 0,
    endUs = Math.min(total, marks.endUs ?? total);
  if ((marks.startUs === undefined && marks.endUs === undefined) || startUs >= endUs) return null;
  return { startUs, endUs };
}
export function nextRate(current: number, direction: 1 | -1) {
  return direction * (current * direction > 0 ? Math.min(4, Math.abs(current) * 2) : 1);
}
export function advancePlayhead(
  current: number,
  elapsed: number,
  speed: number,
  total: number,
  loop: PlayLoop | null,
) {
  const next = current + Math.round(Math.max(0, elapsed) * speed);
  if (
    loop &&
    loop.endUs > loop.startUs &&
    loop.endUs <= total &&
    (next >= loop.endUs || next < loop.startUs)
  ) {
    const length = loop.endUs - loop.startUs;
    return { time: loop.startUs + ((((next - loop.startUs) % length) + length) % length), stop: false };
  }
  return { time: Math.max(0, Math.min(total, next)), stop: speed > 0 ? next >= total : next <= 0 };
}
