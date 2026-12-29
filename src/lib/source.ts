import type { Project } from "../types/vedia";
import { frameUs, nearestFrame } from "./time";

export interface SourceTrim {
  project: Project;
  shotId: string;
  takeId: string;
  slot: "picture" | "voice";
  trim_in_us: number;
  trim_out_us: number;
  choose: boolean;
}

export function validTrim(start: number, end: number, duration: number) {
  return (
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end <= duration &&
    end - start >= 100000
  );
}

// Positions are source-relative. The last selected frame is visible in the
// monitor, but the stored out point is the following exclusive boundary.
export function sourceGrid(duration: number, fps: string) {
  const interval = frameUs(fps);
  const count = Math.max(1, nearestFrame(duration, interval));
  function frameAt(us: number) {
    return Math.max(0, Math.min(count - 1, nearestFrame(us, interval)));
  }
  function at(index: number) {
    return index >= count ? duration : Math.max(0, Math.round(index * interval));
  }
  function endFrame(us: number) {
    return at(Math.max(0, Math.min(count, nearestFrame(us, interval)) - 1));
  }
  return { frameAt, at, count, endFrame };
}

// The opposite endpoint can be off the project grid (old projects or a split
// on an episode frame). Round inward, preserving the untouched endpoint.
export function trimFrameLimits(grid: ReturnType<typeof sourceGrid>, start: number, end: number) {
  const head = grid.frameAt(end - 100_000);
  const tail = grid.frameAt(start + 100_000);
  return {
    lastStart: Math.max(0, grid.at(head) > end - 100_000 ? head - 1 : head),
    firstEnd: Math.min(grid.count, grid.at(tail) < start + 100_000 ? tail + 1 : tail),
  };
}
