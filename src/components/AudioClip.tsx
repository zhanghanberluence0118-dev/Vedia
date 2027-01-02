import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { toPlayableUrl } from "../lib/api";
import { envelope, musicDuration } from "../lib/audio";
import { assembleEpisode, indexAssets, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot, Asset, BgmClip, Project, Take } from "../types/vedia";
import { duckGain, duckWindows, resolveDuckingDepth } from "../lib/ducking";

function musicDuckGain(project: Project, timeUs: number) {
  if (!project.settings.music_ducking) return 1;
  return duckGain(
    duckWindows(assembleEpisode(project)),
    timeUs,
    resolveDuckingDepth(project.settings.ducking_depth),
  );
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
  onBlocked?: () => void,
) {
  const forward = playing && rate > 0;
  el.volume = Math.min(1, Math.max(0, volume));
  el.muted = volume <= 0 || rate <= 0;
  if (!forward && !el.paused) el.pause();
  if (el.readyState === 0) return;
  const previous = lastTarget.get(el);
  lastTarget.set(el, seconds);
  const wrapped = forward && previous != null && seconds < previous;
  const precise = !forward || el.paused || previous == null || wrapped;
  // A decoder may need several display ticks to finish a seek. Cancelling
  // it on every reverse tick can leave the picture frozen indefinitely.
  // A user pause, a single frame step or a loop restart still lands exactly.
  const pending = playing && el.seeking && !wrapped && (forward || el.readyState < 2);
  if (!pending && Math.abs(el.currentTime - seconds) > (precise ? 0.000001 : 0.1)) {
    el.currentTime = Math.max(0, seconds);
  }
  if (!forward) return;
  if (el.playbackRate !== rate) el.playbackRate = rate;
  if (el.paused && !el.ended) {
    const source = el.src;
    void el.play().catch((error) => {
      // Pauses and cuts can abort an earlier play request. Only a real
      // permission denial on the current player needs a fresh user gesture.
      if (error?.name !== "NotAllowedError" || !el.isConnected || !el.paused || el.src !== source)
        return;
      if (onBlocked) return onBlocked();
      const state = useStore.getState();
      if (!state.isPlaying || state.playbackRate <= 0) return;
      state.setIsPlaying(false);
      state.showToast("error", "浏览器阻止了媒体播放。请允许此页面播放声音，再按空格继续。");
    });
  }
}

export function clearIdleMedia(el: HTMLMediaElement) {
  if (!el.paused) el.pause();
  lastTarget.delete(el);
  // React has removed src, but the media pipeline can still retain the old
  // source until a new resource selection is requested.
  if (el.currentSrc || el.networkState !== el.NETWORK_EMPTY) el.load();
}

interface Span {
  startUs: number;
  endUs: number;
}

interface Cue extends Span {
  clip: BgmClip | Take;
  url: string;
}

// Reserve empty players during the user's play action. WebKit checks
// playback permission per element even for cues several minutes later.
// The limit applies to idle elements only, never to active overlapping clips.
export const MAX_IDLE_MUSIC = 16;

export function audioTracks(
  shots: AssembledShot[],
  clips: BgmClip[] | undefined,
  assets: Asset[],
  total: number,
) {
  const voice: Cue[] = [];
  const missing: Span[] = [];
  for (const shot of shots) {
    const clip = shot.voice_take;
    if (!clip) continue;
    const url = toPlayableUrl(shot.voice_asset?.source_path);
    const startUs = shot.timeline_start_us;
    const endUs = Math.min(
      total,
      startUs + Math.min(shot.duration_us, clip.trim_out_us - clip.trim_in_us),
    );
    if (endUs <= startUs) continue;
    if (url) voice.push({ clip, url, startUs, endUs });
    else if (!clip.muted && clip.volume > 0) missing.push({ startUs, endUs });
  }
  const index = indexAssets(assets);
  const music: Cue[][] = [];
  const sorted = (clips ?? [])
    .filter((c) => !c.muted)
    .sort((a, b) => a.timeline_start_us - b.timeline_start_us);
  for (const clip of sorted) {
    const startUs = clip.timeline_start_us;
    const endUs = startUs + musicDuration(clip, total);
    if (endUs <= startUs) continue;
    const url = toPlayableUrl(index.get(clip.asset_id)?.source_path);
    if (!url) {
      if (clip.volume > 0) missing.push({ startUs, endUs });
      continue;
    }
    // Reuse one player for non-overlapping cues, with bounded search even
    // when an imported project contains thousands of simultaneous clips.
    const limit = Math.min(music.length, MAX_IDLE_MUSIC);
    let i = 0;
    while (i < limit && music[i][music[i].length - 1].endUs > startUs) i++;
    const cue = { clip, startUs, endUs, url };
    if (i < limit) music[i].push(cue);
    else music.push([cue]);
  }
  // Only report offline sound where it would have played. Voice and music
  // can overlap, so merge their half-open spans before the binary search.
  const offline: Span[] = [];
  for (const gap of missing.sort((a, b) => a.startUs - b.startUs)) {
    const last = offline[offline.length - 1];
    if (last && gap.startUs <= last.endUs) last.endUs = Math.max(last.endUs, gap.endUs);
    else offline.push(gap);
  }
  return { voice, music, offline };
}

export function cueAt<T extends Span>(cues: T[], time: number, preload: boolean) {
  let lo = 0,
    hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].endUs <= time) lo = mid + 1;
    else hi = mid;
  }
  const cue = cues[lo];
  return cue && cue.startUs <= time + (preload ? 1e6 : 0) ? cue : null;
}

function Player({ cue, gain }: { cue: Cue | null; gain: number }) {
  const ref = useRef<HTMLAudioElement>(null);
  function sync() {
    const el = ref.current;
    if (!el || !cue) return;
    const s = useStore.getState();
    if (s.isPlaying && s.playbackRate < 0) {
      // A silent shuttle doesn't need to decode every music and voice
      // track in reverse. Pausing or returning to forward playback resyncs it.
      if (!el.paused) el.pause();
      el.muted = true;
      return;
    }
    const { clip, startUs, endUs } = cue;
    const elapsed = s.playheadUs - startUs;
    const duration = endUs - startUs;
    if (elapsed < 0 || elapsed >= duration) {
      if (!el.paused) el.pause();
      return;
    }
    const fade = "timeline_start_us" in clip ? envelope(clip, duration, elapsed) : 1;
    const duck =
      "timeline_start_us" in clip
        ? musicDuckGain(s.project, s.playheadUs)
        : 1;
    const volume = clip.muted ? 0 : clip.volume * gain * fade * duck;
    syncMedia(el, (clip.trim_in_us + elapsed) / 1e6, s.isPlaying, volume, s.playbackRate);
  }
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!cue) {
      clearIdleMedia(el);
      return;
    }
    const project = useStore.getState().project;
    sync();
    return useStore.subscribe((state, prev) => {
      if (state.project !== project) return;
      if (
        state.playheadUs !== prev.playheadUs ||
        state.isPlaying !== prev.isPlaying ||
        state.playbackRate !== prev.playbackRate
      )
        sync();
    });
  }, [cue, gain]);
  useEffect(() => {
    const el = ref.current;
    return () => {
      if (!el || el.isConnected) return;
      el.removeAttribute("src");
      clearIdleMedia(el);
    };
  }, []);
  return <audio ref={ref} src={cue?.url} preload="metadata" onLoadedMetadata={sync} />;
}

function Track({ cues, gain, reserve }: { cues: Cue[]; gain: number; reserve: boolean }) {
  const cue = useStore((s) => cueAt(cues, s.playheadUs, s.isPlaying && s.playbackRate > 0 && reserve));
  const idle = useStore((s) => reserve && s.isPlaying);
  return cue || idle ? <Player cue={cue} gain={gain} /> : null;
}

export function ProgramAudio({
  shots,
  clips,
  total,
  voiceGain,
  musicGain,
}: {
  shots: AssembledShot[];
  clips: BgmClip[] | undefined;
  total: number;
  voiceGain: number;
  musicGain: number;
}) {
  const assets = useStore((s) => s.project.assets);
  const { voice, music } = useMemo(
    () => audioTracks(shots, clips, assets, total),
    [shots, clips, assets, total],
  );
  return (
    <>
      {!!voice.length && <Track cues={voice} gain={voiceGain} reserve />}
      {music.map((cues, i) => (
        <Track key={i} cues={cues} gain={musicGain} reserve={i < MAX_IDLE_MUSIC} />
      ))}
    </>
  );
}
