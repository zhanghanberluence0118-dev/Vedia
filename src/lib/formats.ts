import type { Project, ProjectSettings } from "../types/vedia";
export const rates = [
  ["24000/1001", "23.976"],
  ["24/1", "24"],
  ["25/1", "25"],
  ["30000/1001", "29.97"],
  ["30/1", "30"],
  ["50/1", "50"],
  ["60000/1001", "59.94"],
  ["60/1", "60"],
];
export const aspects = [
  ["9:16", "竖屏"],
  ["16:9", "横屏"],
  ["1:1", "方形"],
];

export function setAspect(settings: ProjectSettings, aspect: string) {
  settings.aspect = aspect;
  settings.width = aspect === "16:9" ? 1920 : 1080;
  settings.height = aspect === "1:1" || aspect === "16:9" ? 1080 : 1920;
}

export function isStarter(project: Project) {
  if (project.assets.length || project.episodes.length !== 1) return false;
  const { scenes, cuts, bgm_clips } = project.episodes[0];
  if (cuts?.length || bgm_clips.length || scenes.length !== 1 || scenes[0].shots.length !== 1)
    return false;
  const only = scenes[0].shots[0];
  return !(
    only.picture_description ||
    only.dialogue_text ||
    only.review_marks?.length ||
    only.picture_takes.length ||
    only.voice_takes.length
  );
}
