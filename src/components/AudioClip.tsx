import { useEffect, useRef } from "react";
import { toPlayableUrl } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { BgmClip, Take } from "../types/vedia";

interface Props {
  clip: BgmClip | Take;
  startUs: number;
  path: string;
}

// Re-seek precisely while paused. During playback only correct significant drift.
export function syncMedia(
  el: HTMLMediaElement,
  seconds: number,
  playing: boolean,
  volume: number,
  speed = 1,
) {
  if (el.readyState === 0) return;
  if (Math.abs(el.currentTime - seconds) > (playing ? 0.1 : 0.001)) {
    el.currentTime = Math.max(0, seconds);
  }
  el.volume = Math.min(1, Math.max(0, volume));
  el.playbackRate = Math.min(2, Math.max(0.5, speed));
  if (!playing) el.pause();
  else if (el.paused && !el.ended) void el.play().catch(() => {});
}

export function AudioClip({
  clip,
  startUs,
  path,
  speed = 1,
  timelineDurationUs,
}: Props & { speed?: number; timelineDurationUs?: number }) {
  const ref = useRef<HTMLAudioElement>(null);
  const elapsed = useWorkbenchStore((s) => s.playheadUs) - startUs;
  const time = clip.trim_in_us + elapsed * speed;
  const playing = useWorkbenchStore((s) => s.isPlaying);
  const limit = timelineDurationUs ?? (clip.trim_out_us - clip.trim_in_us) / speed;
  const active = elapsed >= 0 && elapsed < limit && time < clip.trim_out_us;
  const sync = () => {
    const el = ref.current;
    if (!el) return;
    if (!active) el.pause();
    else syncMedia(el, time / 1e6, playing, clip.volume, speed);
  };
  useEffect(sync, [time, playing, clip, active, speed]);
  return (
    <audio ref={ref} src={toPlayableUrl(path) ?? undefined} preload="metadata" onLoadedMetadata={sync} />
  );
}
