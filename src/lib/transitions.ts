import type { AssembledShot, Shot, ShotTransition, TransitionKind } from "../types/vedia";
import { shotLength } from "./cuts";

export const DEFAULT_TRANSITION_US = 500_000;
export const MIN_TRANSITION_US = 100_000;
export const MIN_SHOT_REMAIN_US = 100_000;

export const CUT_TRANSITION: ShotTransition = { kind: "none", duration_us: DEFAULT_TRANSITION_US };

export function normalizeTransition(value?: ShotTransition | null): ShotTransition {
  if (!value || value.kind === "none" || value.duration_us <= 0) return { ...CUT_TRANSITION };
  const kind: TransitionKind =
    value.kind === "crossfade" || value.kind === "fade_black" ? value.kind : "none";
  return { kind, duration_us: Math.max(0, Math.round(value.duration_us || DEFAULT_TRANSITION_US)) };
}

export function overlapUs(transition?: ShotTransition | null) {
  const next = normalizeTransition(transition);
  return next.kind === "crossfade" ? next.duration_us : 0;
}

export function maxTransitionUs(leftUs: number, rightUs: number) {
  return Math.max(0, Math.min(leftUs, rightUs) - MIN_SHOT_REMAIN_US);
}

export function clampTransition(
  transition: ShotTransition | undefined,
  leftUs: number,
  rightUs: number,
): ShotTransition {
  const next = normalizeTransition(transition);
  if (next.kind === "none") return { ...CUT_TRANSITION };
  const budget = maxTransitionUs(leftUs, rightUs);
  if (budget < MIN_TRANSITION_US) return { ...CUT_TRANSITION };
  return { kind: next.kind, duration_us: Math.min(Math.max(next.duration_us, MIN_TRANSITION_US), budget) };
}

export function shotDuration(shot: Shot) {
  const picture = shot.picture_takes.find((t) => t.id === shot.active_picture_id);
  const voice = shot.voice_takes.find((t) => t.id === shot.active_voice_id);
  return shotLength(shot, picture, voice);
}

export function placeOnTimeline<T extends { duration_us: number; timeline_start_us: number; transition_out: ShotTransition }>(
  shots: T[],
) {
  let cursor = 0;
  for (let i = 0; i < shots.length; i++) {
    shots[i].timeline_start_us = cursor;
    const overlap =
      i + 1 < shots.length
        ? overlapUs(clampTransition(shots[i].transition_out, shots[i].duration_us, shots[i + 1].duration_us))
        : 0;
    cursor += shots[i].duration_us - overlap;
  }
  return shots;
}

export function timelineDuration(shots: { timeline_start_us: number; duration_us: number }[]) {
  const last = shots[shots.length - 1];
  return last ? last.timeline_start_us + last.duration_us : 0;
}

export function coveringShots(shots: AssembledShot[], playheadUs: number) {
  return shots.filter(
    (shot) => playheadUs >= shot.timeline_start_us && playheadUs < shot.timeline_start_us + shot.duration_us,
  );
}

export function transitionLabel(kind: TransitionKind) {
  if (kind === "crossfade") return "叠化";
  if (kind === "fade_black") return "黑场";
  return "硬切";
}
