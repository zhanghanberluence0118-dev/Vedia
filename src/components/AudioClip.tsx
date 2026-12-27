import { useEffect, useRef } from "react";
import { toPlayableUrl } from "../lib/api";
import { envelope, musicDuration } from "../lib/audio";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { BgmClip, Take } from "../types/vedia";

interface Props {
  clip: BgmClip | Take;
  startUs: number;
  endUs: number;
  gain: number;
  path: string;
}

const lastTarget = new WeakMap<HTMLMediaElement, number>();

// Native media playback handles forward audio. Reverse shuttle uses silent
// frame seeking because negative playback rates don't work on every WebView.
export function syncMedia(
  el: HTMLMediaElement,
  seconds: number,
  playing: boolean,
  volume: number,
  rate = 1,
) {
  const forward = playing && rate > 0;
  el.volume = Math.min(1, Math.max(0, volume));
  el.muted = volume <= 0 || rate <= 0;
  if (!forward && !el.paused) el.pause();
  if (el.readyState === 0) return;
  const previous = lastTarget.get(el);
  lastTarget.set(el, seconds);
  const precise = !forward || el.paused || previous == null || seconds < previous;
  if (Math.abs(el.currentTime - seconds) > (precise ? 0.000001 : 0.1)) {
    el.currentTime = Math.max(0, seconds);
  }
  if (!forward) return;
  if (el.playbackRate !== rate) el.playbackRate = rate;
  if (el.paused && !el.ended) void el.play().catch(() => {});
}

export function AudioClip({ clip, startUs, endUs, path, gain }: Props) {
  const ref = useRef<HTMLAudioElement>(null);
  const elapsed = useWorkbenchStore((s) => s.playheadUs) - startUs;
  const playing = useWorkbenchStore((s) => s.isPlaying);
  const rate = useWorkbenchStore((s) => s.playbackRate);
  const music = "timeline_start_us" in clip;
  const duration = music
    ? musicDuration(clip, endUs)
    : Math.min(endUs - startUs, clip.trim_out_us - clip.trim_in_us);
  const volume = clip.muted ? 0 : clip.volume * gain * (music ? envelope(clip, duration, elapsed) : 1);
  const sync = () => {
    const el = ref.current;
    if (!el) return;
    if (elapsed < 0 || elapsed >= duration) el.pause();
    else syncMedia(el, (clip.trim_in_us + elapsed) / 1e6, playing, volume, rate);
  };
  useEffect(sync, [elapsed, duration, playing, clip, volume, rate]);
  useEffect(() => {
    const el = ref.current;
    return () => el?.pause();
  }, []);
  return (
    <audio
      ref={ref}
      src={toPlayableUrl(path) ?? undefined}
      preload="metadata"
      onLoadedMetadata={sync}
    />
  );
}
