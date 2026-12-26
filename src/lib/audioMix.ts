import type { AssembledShot, AudioMix, Episode, Project, TrackMix } from "../types/vedia";

export const DEFAULT_LOUDNESS_LUFS = -16;
export const DEFAULT_DUCKING_DB = -12;
export const LOUDNESS_PRESETS = [
  { id: "broadcast", label: "广播 -23 LUFS", value: -23 },
  { id: "dialogue", label: "对白 -16 LUFS", value: -16 },
  { id: "online", label: "网络 -14 LUFS", value: -14 },
] as const;

export function defaultTrackMix(): TrackMix {
  return { muted: false, solo: false };
}

export function defaultAudioMix(): AudioMix {
  return {
    voice_loudness_enabled: false,
    voice_loudness_target_lufs: DEFAULT_LOUDNESS_LUFS,
    bgm_ducking_enabled: false,
    bgm_ducking_db: DEFAULT_DUCKING_DB,
    picture: defaultTrackMix(),
    voice: defaultTrackMix(),
    bgm: defaultTrackMix(),
  };
}

export function normalizeAudioMix(mix?: Partial<AudioMix> | null): AudioMix {
  const base = defaultAudioMix();
  if (!mix) return base;
  const lufs = Number(mix.voice_loudness_target_lufs);
  const duck = Number(mix.bgm_ducking_db);
  return {
    voice_loudness_enabled: !!mix.voice_loudness_enabled,
    voice_loudness_target_lufs: Number.isFinite(lufs)
      ? Math.min(-9, Math.max(-24, lufs))
      : DEFAULT_LOUDNESS_LUFS,
    bgm_ducking_enabled: !!mix.bgm_ducking_enabled,
    bgm_ducking_db: Number.isFinite(duck) ? Math.min(0, Math.max(-36, duck)) : DEFAULT_DUCKING_DB,
    picture: { ...defaultTrackMix(), ...mix.picture },
    voice: { ...defaultTrackMix(), ...mix.voice },
    bgm: { ...defaultTrackMix(), ...mix.bgm },
  };
}

export function normalizeProjectMix(project: Project): Project {
  return {
    ...project,
    episodes: project.episodes.map((episode) => ({
      ...episode,
      audio_mix: normalizeAudioMix(episode.audio_mix),
      cuts: episode.cuts?.map((cut) => ({
        ...cut,
        audio_mix: normalizeAudioMix(cut.audio_mix),
      })),
    })),
  };
}

export function episodeMix(episode?: Episode | null): AudioMix {
  return normalizeAudioMix(episode?.audio_mix);
}

export function anySolo(mix: AudioMix): boolean {
  return mix.picture.solo || mix.voice.solo || mix.bgm.solo;
}

export function trackAudible(mix: AudioMix, track: TrackMix): boolean {
  if (track.muted) return false;
  return anySolo(mix) ? track.solo : true;
}

export function dbToLinear(db: number): number {
  return Number.isFinite(db) ? 10 ** (db / 20) : 1;
}

export function voiceIntervals(project: Project, shots: AssembledShot[]): Array<[number, number]> {
  const ep =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  const mix = episodeMix(ep);
  if (!trackAudible(mix, mix.voice)) return [];
  const ranges: Array<[number, number]> = [];
  for (const shot of shots) {
    const take = shot.voice_take;
    if (!take || take.volume <= 0.001) continue;
    const dur = Math.min(shot.duration_us, Math.max(0, take.trim_out_us - take.trim_in_us));
    if (dur <= 0) continue;
    ranges.push([shot.timeline_start_us, shot.timeline_start_us + dur]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

export function duckGainAt(mix: AudioMix, intervals: Array<[number, number]>, timeUs: number): number {
  if (!mix.bgm_ducking_enabled) return 1;
  return intervals.some(([start, end]) => timeUs >= start && timeUs < end)
    ? dbToLinear(mix.bgm_ducking_db)
    : 1;
}

export function loudnessGain(measuredLufs: number | null | undefined, targetLufs: number): number {
  if (measuredLufs == null || !Number.isFinite(measuredLufs) || !Number.isFinite(targetLufs)) {
    return 1;
  }
  return dbToLinear(targetLufs - measuredLufs);
}

export function previewClipVolume(volume: number, gain = 1): number {
  return Math.min(1, Math.max(0, volume * gain));
}
