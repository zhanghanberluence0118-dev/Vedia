import { assembleEpisode, useWorkbenchStore as store } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { frameUs, nearestFrame } from "./time";
import { singleShot } from "./shotSelection";
import { shotAt } from "./timeline";
import { episodeLength } from "./transport";

export function togglePlayback() {
  const s = store.getState();
  const total = episodeLength(assembleEpisode(s.project));
  if (!total || s.busyLabel) return;
  if (!s.isPlaying && s.playheadUs >= total) s.setPlayheadUs(0);
  s.setIsPlaying(!s.isPlaying);
}

export function seekTo(us: number) {
  if (!Number.isFinite(us)) return;
  const s = store.getState();
  const shots = assembleEpisode(s.project);
  const time = Math.max(0, Math.min(episodeLength(shots), Math.round(us)));
  const target = shots[shotAt(shots, time)];
  const select = target && (s.selectedShotId !== target.shot_id || s.selectedShotIds.length > 1);
  // A single update makes the new decoder binding and position observable
  // together, including when a scrub crosses a cut during a loop.
  if (!select && !s.isPlaying && !s.loopRange && time === s.playheadUs) return;
  store.setState({
    playheadUs: time,
    isPlaying: false,
    loopRange: null,
    playbackRate: 1,
    ...(select ? { ...singleShot(target.shot_id), editGroup: null } : {}),
  });
}

export function seekFrames(steps: number) {
  const s = store.getState();
  const frame = frameUs(s.project.settings.fps);
  seekTo((nearestFrame(s.playheadUs, frame) + steps) * frame);
}

export function seekShot(delta: number, follow: "selection" | "playhead" = "playhead") {
  const s = store.getState();
  const shots = assembleEpisode(s.project);
  const index =
    follow === "selection"
      ? shots.findIndex((shot) => shot.shot_id === s.selectedShotId)
      : shotAt(shots, s.playheadUs);
  const next = shots[index + delta];
  if (next) s.selectShot(next.shot_id, true);
}

export function scrubTime(fraction: number, total: number, frame: number) {
  if (fraction >= 1) return total;
  const snapped = Math.round(nearestFrame(Math.max(0, fraction) * total, frame) * frame);
  return Math.min(snapped, total);
}

// At the tail the playhead is on the exclusive out point. Keep the viewer
// on the final presented frame rather than showing a frame cut from the take.
export function videoPosition(shot: AssembledShot, time: number, frame: number) {
  const end = shot.timeline_start_us + shot.duration_us;
  const presented = time >= end ? Math.round((nearestFrame(end, frame) - 1) * frame) : time;
  const inside = Math.max(0, Math.min(shot.duration_us - 1, presented - shot.timeline_start_us));
  return ((shot.picture_take?.trim_in_us ?? 0) + inside) / 1e6;
}
