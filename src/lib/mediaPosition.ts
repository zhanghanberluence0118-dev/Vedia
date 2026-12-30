import type { AssembledShot } from "../types/vedia";
import { frameUs, nearestFrame } from "./time";
import { shotAt } from "./timeline";
import { episodeLength, type Marks } from "./transport";

// A replacement take can change duration without inserting, removing or
// reordering shots. The playhead is independent of the inspector selection.
// In points belong to the shot on the right of a cut. Exclusive out points
// belong to the shot on its left and follow that shot's end when it changes.
export function mediaPosition(
  before: AssembledShot[],
  after: AssembledShot[],
  playheadUs: number,
  marks: Marks,
  fps: string,
) {
  const total = episodeLength(after);
  const frame = frameUs(fps);
  function move(time: number, kind: "in" | "out" | "cursor") {
    if (time >= episodeLength(before)) return total;
    const out = kind === "out";
    const index = nearestFrame(time, frame);
    let i = shotAt(before, time);
    if (kind !== "cursor") {
      // The program clock quantizes cuts once. Comparing rounded microseconds
      // against an unrounded cut can otherwise assign one frame to both shots.
      const sample = out ? index - 1 : index;
      while (i > 0 && nearestFrame(before[i].timeline_start_us, frame) > sample) i--;
      while (i + 1 < before.length && nearestFrame(before[i + 1].timeline_start_us, frame) <= sample)
        i++;
    }
    const from = before[i],
      to = after[i];
    if (!from || !to || from.shot_id !== to.shot_id) return Math.min(time, total);
    if (from.timeline_start_us === to.timeline_start_us && from.duration_us === to.duration_us)
      return time;
    const end = to.timeline_start_us + to.duration_us;
    const shifted = to.timeline_start_us + (time - from.timeline_start_us);
    const endFrame = nearestFrame(end, frame);
    if (kind === "cursor")
      return shifted < end
        ? shifted
        : Math.max(to.timeline_start_us, Math.round((endFrame - 1) * frame));

    const first = nearestFrame(to.timeline_start_us, frame);
    const oldEnd = nearestFrame(from.timeline_start_us + from.duration_us, frame);
    const localFrame = index - nearestFrame(from.timeline_start_us, frame);
    const anchor = out && index === oldEnd ? endFrame : first + localFrame;
    const boundary = out
      ? Math.min(endFrame, Math.max(first + 1, anchor))
      : Math.min(endFrame - 1, Math.max(first, anchor));
    return out && boundary === endFrame && end === total ? total : Math.round(boundary * frame);
  }
  const startUs = marks.startUs == null ? undefined : move(marks.startUs, "in");
  const endUs = marks.endUs == null ? undefined : move(marks.endUs, "out");
  return {
    playheadUs: move(playheadUs, "cursor"),
    marks:
      startUs === marks.startUs && endUs === marks.endUs
        ? marks
        : {
            ...(startUs != null ? { startUs } : {}),
            ...(endUs != null ? { endUs } : {}),
          },
  };
}
