import type { BrowserRenderMaxEdge } from "./browserRenderPlan";
import type { Project } from "../types/vedia";

export const formats = {
  mp4: "MP4",
  webm: "WebM",
  fcpxml: "FCPXML",
  jianying: "剪映草稿",
} as const;
export type DeliveryFormat = keyof typeof formats;
export type DeliveryRange = { startUs: number; endUs: number };
export type BrowserFormat = "webm" | "mp4";
export interface ReviewEncoding {
  format: BrowserFormat;
  maxEdge: BrowserRenderMaxEdge;
}
export type Deliver = (
  output: Project,
  range?: DeliveryRange,
  subtitle?: boolean,
  encoding?: ReviewEncoding,
) => void;

/** Derive export-only settings. Never mark the source edit dirty. */
export function videoOutput(
  project: Project,
  size: number,
  browser: boolean,
  captions: "all" | "enabled" | "none",
) {
  const { width, height } = project.settings;
  const edge = browser ? Math.max(width, height) : Math.min(width, height);
  const ratio = size ? Math.min(1, size / edge) : 1;
  const fit = (n: number) => Math.max(2, 2 * Math.round((n * ratio) / 2));
  const output = size
    ? { ...project, settings: { ...project.settings, width: fit(width), height: fit(height) } }
    : project;
  if (captions === "enabled" || (browser && captions === "none")) return output;
  const enable = captions === "all";
  return {
    ...output,
    episodes: project.episodes.map((ep) =>
      ep.id !== project.active_episode_id
        ? ep
        : {
            ...ep,
            scenes: ep.scenes.map((scene) => ({
              ...scene,
              shots: scene.shots.map((shot) =>
                shot.subtitle_enabled === enable ? shot : { ...shot, subtitle_enabled: enable },
              ),
            })),
          },
    ),
  };
}
