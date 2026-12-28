import { useEffect, useRef } from "react";
import { toPlayableUrl } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { BgmClip, Take } from "../types/vedia";

interface Props {
  clip: BgmClip | Take;
  startUs: number;
  path: string;
  volume?: number;
}

// Re-seek precisely while paused. During playback only correct significant drift.
export function syncMedia(
  el: HTMLMediaElement,
  seconds: number,
  playing: boolean,
  volume: number,
  rate = 1,
) {
  if (el.readyState === 0) return;
  const shuttle = playing ? rate : 0;
  if (Math.abs(el.currentTime - seconds) > (playing && shuttle > 0 ? 0.1 : 0.001)) {
    el.currentTime = Math.max(0, seconds);
  }
  el.volume = Math.min(1, Math.max(0, volume));
  if (!playing || shuttle <= 0) {
    el.pause();
    return;
  }
  el.playbackRate = Math.min(4, Math.max(0.25, shuttle));
  if (el.paused && !el.ended) void el.play().catch(() => {});
}

export function AudioClip({ clip, startUs, path, volume }: Props) {
  const ref = useRef<HTMLAudioElement>(null);
  const time = useWorkbenchStore((s) => s.playheadUs) - startUs + clip.trim_in_us;
  const playing = useWorkbenchStore((s) => s.isPlaying);
  const rate = useWorkbenchStore((s) => s.shuttleRate);
  const active = time >= clip.trim_in_us && time < clip.trim_out_us;
  const level = volume ?? clip.volume;
  const sync = () => {
    const el = ref.current;
    if (!el) return;
    if (!active) el.pause();
    else syncMedia(el, time / 1e6, playing, level, rate);
  };
  useEffect(sync, [time, playing, clip, active, level, rate]);
  return (
    <audio ref={ref} src={toPlayableUrl(path) ?? undefined} preload="metadata" onLoadedMetadata={sync} />
  );
}
