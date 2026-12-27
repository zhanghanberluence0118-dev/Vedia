import type { AssembledShot, BgmClip } from "../types/vedia";

export type Bus = "picture" | "voice" | "music";
export type Ramps = { fade_in_us?: number; fade_out_us?: number };

export function musicDuration(clip: BgmClip, endUs: number) {
  return Math.max(0, Math.min(clip.trim_out_us - clip.trim_in_us, endUs - clip.timeline_start_us));
}

// Mirror BgmClip::fades. Re-cutting a sequence must not overwrite the user's
// intended fade lengths when it temporarily trims the end of a piece of music.
export function ramps({ fade_in_us = 0, fade_out_us = 0 }: Ramps, duration: number) {
  const head = Math.max(0, fade_in_us),
    tail = Math.max(0, fade_out_us);
  if (head + tail <= duration) return { head, tail };
  if (duration <= 0) return { head: 0, tail: 0 };
  const split = Math.round((head / (head + tail)) * duration);
  return { head: split, tail: duration - split };
}

export function envelope(clip: Ramps, duration: number, elapsed: number) {
  if (elapsed < 0 || elapsed >= duration) return 0;
  const { head, tail } = ramps(clip, duration);
  if (elapsed < head) return elapsed / head;
  if (elapsed > duration - tail) return (duration - elapsed) / tail;
  return 1;
}

// HTMLMediaElement has a unity ceiling. Preserve the ratios of all tracks,
// using a single fixed monitor gain across cuts, gaps and solo changes.
export function monitorGain(shots: AssembledShot[], music: BgmClip[], endUs: number) {
  let peak = 1;
  for (const s of shots) {
    if (s.picture_asset?.has_audio && s.picture_take && !s.picture_take.muted)
      peak = Math.max(peak, s.picture_take.volume);
    if (s.voice_asset?.has_audio && s.voice_take && !s.voice_take.muted)
      peak = Math.max(peak, s.voice_take.volume);
  }
  for (const b of music) {
    if (!b.muted && musicDuration(b, endUs) > 0) peak = Math.max(peak, b.volume);
  }
  return 1 / peak;
}
