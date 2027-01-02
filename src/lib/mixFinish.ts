import type { Project } from "../types/vedia";
import { assembleEpisode } from "../store/useWorkbenchStore";
import { applyLoudnessGain, resolveLoudnessTarget } from "./loudness";
import { applyMusicDuck, duckWindows, resolveDuckingDepth } from "./ducking";

export interface MixFinish {
  ducking: boolean;
  depth: number;
  loudness: ReturnType<typeof resolveLoudnessTarget>;
}

export function mixFinish(project: Project): MixFinish {
  return {
    ducking: !!project.settings.music_ducking,
    depth: resolveDuckingDepth(project.settings.ducking_depth),
    loudness: resolveLoudnessTarget(project.settings.loudness_lufs),
  };
}

export function finishBrowserMix(
  project: Project,
  dialogue: { left: Float32Array; right: Float32Array },
  music: { left: Float32Array; right: Float32Array },
  sampleRate: number,
  originUs: number,
) {
  const finish = mixFinish(project);
  if (finish.ducking) {
    applyMusicDuck(
      music.left,
      music.right,
      sampleRate,
      originUs,
      duckWindows(assembleEpisode(project)),
      finish.depth,
    );
  }
  const left = dialogue.left;
  const right = dialogue.right;
  for (let i = 0; i < left.length; i++) {
    left[i] += music.left[i];
    right[i] += music.right[i];
  }
  if (finish.loudness) applyLoudnessGain(left, right, sampleRate, finish.loudness);
  return { left, right };
}
