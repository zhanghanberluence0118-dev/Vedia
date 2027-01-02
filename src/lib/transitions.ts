import type { AssembledShot, Shot, ShotTransition, TransitionKind } from "../types/vedia";

export const DEFAULT_TRANSITION_US = 300_000;
export const MIN_TRANSITION_US = 200_000;
export const MAX_TRANSITION_US = 500_000;

export const TRANSITION_KINDS: { id: TransitionKind | "none"; label: string }[] = [
  { id: "none", label: "硬切" },
  { id: "dissolve", label: "叠化" },
  { id: "fade_black", label: "黑场" },
];

export function resolveTransition(value: ShotTransition | null | undefined): ShotTransition | null {
  if (!value || (value.kind !== "dissolve" && value.kind !== "fade_black")) return null;
  const duration = Number.isSafeInteger(value.duration_us) ? value.duration_us : DEFAULT_TRANSITION_US;
  return {
    kind: value.kind,
    duration_us: Math.min(MAX_TRANSITION_US, Math.max(MIN_TRANSITION_US, duration)),
  };
}

export function clampTransition(
  transition: ShotTransition | null,
  outgoingUs: number,
  incomingUs: number,
) {
  if (!transition) return null;
  const room = Math.min(outgoingUs, incomingUs);
  if (room < MIN_TRANSITION_US) return null;
  return {
    ...transition,
    duration_us: Math.min(transition.duration_us, room, MAX_TRANSITION_US),
  };
}

export interface CutTransition {
  kind: TransitionKind;
  duration_us: number;
  cutUs: number;
  from: number;
  to: number;
}

/** Transitions sit on existing cuts. Shot starts and episode length stay put. */
export function cutTransitions(shots: AssembledShot[]): CutTransition[] {
  const cuts: CutTransition[] = [];
  for (let i = 0; i < shots.length - 1; i++) {
    const outgoing = shots[i];
    const incoming = shots[i + 1];
    const resolved = clampTransition(
      resolveTransition(outgoing.transition_out),
      outgoing.duration_us,
      incoming.duration_us,
    );
    if (!resolved) continue;
    cuts.push({
      kind: resolved.kind,
      duration_us: resolved.duration_us,
      cutUs: incoming.timeline_start_us,
      from: i,
      to: i + 1,
    });
  }
  return cuts;
}

export interface TransitionBlend {
  cut: CutTransition;
  outgoing: number;
  incoming: number;
  black: number;
}

/** Weights for the picture at `timeUs`. Reverse playback uses the same clock. */
export function transitionAt(cuts: CutTransition[], timeUs: number): TransitionBlend | null {
  for (const cut of cuts) {
    const half = cut.duration_us / 2;
    const start = cut.cutUs - half;
    const end = cut.cutUs + half;
    if (timeUs < start || timeUs >= end) continue;
    if (cut.kind === "fade_black") {
      if (timeUs < cut.cutUs) {
        const outgoing = half <= 0 ? 0 : (cut.cutUs - timeUs) / half;
        return { cut, outgoing, incoming: 0, black: 1 - outgoing };
      }
      const incoming = half <= 0 ? 1 : (timeUs - cut.cutUs) / half;
      return { cut, outgoing: 0, incoming, black: 1 - incoming };
    }
    const progress = cut.duration_us <= 0 ? 1 : (timeUs - start) / cut.duration_us;
    return { cut, outgoing: 1 - progress, incoming: progress, black: 0 };
  }
  return null;
}

export function shotTransition(shot: Shot | undefined) {
  return resolveTransition(shot?.transition_out);
}
