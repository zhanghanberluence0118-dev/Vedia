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
