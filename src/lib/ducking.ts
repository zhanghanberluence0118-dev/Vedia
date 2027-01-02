import type { AssembledShot } from "../types/vedia";

/** Conservative defaults: music stays present, dialogue stays intelligible. */
export const DEFAULT_DUCKING_DEPTH = 0.4;
export const DUCK_ATTACK_US = 80_000;
export const DUCK_RELEASE_US = 200_000;

export function resolveDuckingDepth(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_DUCKING_DEPTH;
  return Math.min(0.7, Math.max(0.2, value));
}

export function voiceAudible(shot: AssembledShot) {
  const take = shot.voice_take;
  return !!(
    take &&
    shot.voice_asset?.has_audio &&
    !take.muted &&
    take.volume > 0 &&
    take.trim_out_us > take.trim_in_us
  );
}

export interface DuckWindow {
  startUs: number;
  endUs: number;
}

/** Dialogue windows on the episode clock. Adjacent shots merge so the bed
 * does not pump between consecutive lines. */
export function duckWindows(shots: AssembledShot[]): DuckWindow[] {
  const windows: DuckWindow[] = [];
  for (const shot of shots) {
    if (!voiceAudible(shot)) continue;
    const startUs = shot.timeline_start_us;
    const endUs = startUs + shot.duration_us;
    const last = windows[windows.length - 1];
    if (last && startUs <= last.endUs + 1) last.endUs = Math.max(last.endUs, endUs);
    else windows.push({ startUs, endUs });
  }
  return windows;
}

function ramp(elapsed: number, length: number) {
  if (length <= 0) return 1;
  return Math.min(1, Math.max(0, elapsed / length));
}

/** 1 = full music, `1 - depth` = fully ducked. Attack/release stay smooth. */
export function duckGain(windows: DuckWindow[], timeUs: number, depth: number) {
  const amount = resolveDuckingDepth(depth);
  let ducked = 0;
  for (const window of windows) {
    if (timeUs < window.startUs - DUCK_ATTACK_US || timeUs > window.endUs + DUCK_RELEASE_US)
      continue;
    let local = 1;
    if (timeUs < window.startUs) local = ramp(timeUs - (window.startUs - DUCK_ATTACK_US), DUCK_ATTACK_US);
    else if (timeUs > window.endUs)
      local = 1 - ramp(timeUs - window.endUs, DUCK_RELEASE_US);
    ducked = Math.max(ducked, local);
  }
  return 1 - amount * ducked;
}

/** Mix music into dedicated accumulators so ducking never touches dialogue. */
export function applyMusicDuck(
  musicLeft: Float32Array,
  musicRight: Float32Array,
  sampleRate: number,
  originUs: number,
  windows: DuckWindow[],
  depth: number,
) {
  if (!windows.length) return;
  for (let i = 0; i < musicLeft.length; i++) {
    const timeUs = originUs + Math.round((i * 1e6) / sampleRate);
    const gain = duckGain(windows, timeUs, depth);
    if (gain === 1) continue;
    musicLeft[i] *= gain;
    musicRight[i] *= gain;
  }
}
