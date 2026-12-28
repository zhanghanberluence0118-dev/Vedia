import { clampSpeed, MIN_SOURCE_US, sourceLength, sourceOffsetUs } from "./cuts";
import { uid } from "./time";
import type { Episode, Project, ReviewMark, Shot, Take } from "../types/vedia";

export function normalizeShot(shot: Shot): Shot {
  return { ...shot, speed: clampSpeed(shot.speed) };
}

export function normalizeProject(project: Project): Project {
  return {
    ...project,
    episodes: project.episodes.map((episode) => ({
      ...episode,
      scenes: episode.scenes.map((scene) => ({
        ...scene,
        shots: scene.shots.map(normalizeShot),
      })),
      cuts: episode.cuts?.map((cut) => ({
        ...cut,
        scenes: cut.scenes.map((scene) => ({
          ...scene,
          shots: scene.shots.map(normalizeShot),
        })),
      })),
    })),
  };
}

export function splitDialogue(text: string, ratio: number): [string, string] {
  if (!text) return ["", ""];
  const chars = [...text];
  const target = Math.round(chars.length * Math.min(1, Math.max(0, ratio)));
  const punct = /[，。！？、,.!?;；：:\s]/;
  let index = Math.min(chars.length, Math.max(0, target));
  for (let delta = 0; delta <= 4; delta++) {
    const left = index - delta;
    const right = index + delta;
    if (left > 0 && punct.test(chars[left - 1] ?? "")) {
      index = left;
      break;
    }
    if (right < chars.length && punct.test(chars[right] ?? "")) {
      index = right + 1;
      break;
    }
  }
  return [chars.slice(0, index).join(""), chars.slice(index).join("")];
}

function cloneTake(take: Take): Take {
  return { ...take, id: uid() };
}

function splitTakes(takes: Take[], sourceDelta: number, side: "left" | "right"): Take[] {
  return takes.map((take) => {
    const copy = side === "right" ? cloneTake(take) : { ...take };
    const splitAt = Math.min(
      copy.trim_out_us,
      Math.max(copy.trim_in_us, copy.trim_in_us + sourceDelta),
    );
    if (side === "left") copy.trim_out_us = Math.max(copy.trim_in_us + 1, splitAt);
    else copy.trim_in_us = Math.min(copy.trim_out_us - 1, splitAt);
    return copy;
  });
}

function remapActive(takes: Take[], previous: Take[], activeId: string | null) {
  if (!activeId) return takes[0]?.id ?? null;
  const index = previous.findIndex((take) => take.id === activeId);
  return takes[index]?.id ?? takes[0]?.id ?? null;
}

function splitMarks(marks: ReviewMark[] | undefined, cutUs: number, side: "left" | "right") {
  return (marks ?? [])
    .filter((mark) => (side === "left" ? mark.offset_us < cutUs : mark.offset_us >= cutUs))
    .map((mark) =>
      side === "right"
        ? { ...mark, id: uid(), offset_us: Math.max(0, mark.offset_us - cutUs) }
        : { ...mark },
    );
}

export function findShotLocation(project: Project, shotId: string) {
  for (const episode of project.episodes) {
    for (const scene of episode.scenes) {
      const index = scene.shots.findIndex((shot) => shot.id === shotId);
      if (index >= 0) return { episode, scene, index, shot: scene.shots[index] };
    }
  }
  return null;
}

export function activeEpisode(project: Project): Episode | null {
  return (
    project.episodes.find((episode) => episode.id === project.active_episode_id) ??
    project.episodes[0] ??
    null
  );
}

export interface SplitResult {
  leftId: string;
  rightId: string;
}

export function splitShotAt(
  project: Project,
  shotId: string,
  timelineOffsetUs: number,
  assembledDurationUs: number,
): SplitResult | { error: string } {
  const location = findShotLocation(project, shotId);
  if (!location) return { error: "找不到要切分的镜头" };
  const shot = location.shot;
  const speed = clampSpeed(shot.speed);
  const picture = shot.picture_takes.find((take) => take.id === shot.active_picture_id) ?? null;
  const voice = shot.voice_takes.find((take) => take.id === shot.active_voice_id) ?? null;
  const source = sourceLength(shot, picture, voice);
  if (timelineOffsetUs <= 0 || timelineOffsetUs >= assembledDurationUs) {
    return { error: "播放头不在镜头内部，无法切分" };
  }
  const sourceDelta = sourceOffsetUs(timelineOffsetUs, speed);
  if (sourceDelta < MIN_SOURCE_US || source - sourceDelta < MIN_SOURCE_US) {
    return { error: "切分后片段过短，两侧都需至少保留 0.1 秒" };
  }

  const ratio = assembledDurationUs > 0 ? timelineOffsetUs / assembledDurationUs : 0.5;
  const [leftText, rightText] = splitDialogue(shot.dialogue_text, ratio);
  const leftFallback = Math.max(1, Math.round(shot.fallback_duration_us * ratio));
  const right: Shot = {
    ...structuredClone(shot),
    id: uid(),
    title: shot.title.endsWith(" · 续") ? shot.title : shot.title + " · 续",
    dialogue_text: rightText,
    picture_description: shot.picture_description,
    fallback_duration_us: Math.max(1, shot.fallback_duration_us - leftFallback),
    speed,
    review_marks: splitMarks(shot.review_marks, timelineOffsetUs, "right"),
    picture_takes: splitTakes(shot.picture_takes, sourceDelta, "right"),
    voice_takes: splitTakes(shot.voice_takes, sourceDelta, "right"),
  };
  right.active_picture_id = remapActive(right.picture_takes, shot.picture_takes, shot.active_picture_id);
  right.active_voice_id = remapActive(right.voice_takes, shot.voice_takes, shot.active_voice_id);
  for (const mark of right.review_marks ?? []) {
    const pictureTake = right.picture_takes.find((take) => take.id === right.active_picture_id);
    const voiceTake = right.voice_takes.find((take) => take.id === right.active_voice_id);
    if (pictureTake) {
      mark.picture_id = pictureTake.id;
      mark.picture_in_us = pictureTake.trim_in_us;
    }
    if (voiceTake) {
      mark.voice_id = voiceTake.id;
      mark.voice_in_us = voiceTake.trim_in_us;
    }
  }

  shot.dialogue_text = leftText;
  shot.fallback_duration_us = leftFallback;
  shot.speed = speed;
  shot.review_marks = splitMarks(shot.review_marks, timelineOffsetUs, "left");
  shot.picture_takes = splitTakes(shot.picture_takes, sourceDelta, "left");
  shot.voice_takes = splitTakes(shot.voice_takes, sourceDelta, "left");
  if (shot.active_picture_id && !shot.picture_takes.some((take) => take.id === shot.active_picture_id)) {
    shot.active_picture_id = shot.picture_takes[0]?.id ?? null;
  }
  if (shot.active_voice_id && !shot.voice_takes.some((take) => take.id === shot.active_voice_id)) {
    shot.active_voice_id = shot.voice_takes[0]?.id ?? null;
  }

  location.scene.shots.splice(location.index + 1, 0, right);
  location.scene.shots.forEach((item, index) => {
    item.number = index + 1;
  });
  return { leftId: shot.id, rightId: right.id };
}

export function rippleDeleteShots(project: Project, shotIds: string[]) {
  const ids = new Set(shotIds);
  if (!ids.size) return false;
  const episode = activeEpisode(project);
  if (!episode) return false;
  let removed = 0;
  for (const scene of episode.scenes) {
    const before = scene.shots.length;
    scene.shots = scene.shots.filter((shot) => !ids.has(shot.id));
    removed += before - scene.shots.length;
    scene.shots.forEach((shot, index) => {
      shot.number = index + 1;
    });
  }
  return removed > 0;
}

export function applyShotSpeed(shot: Shot, nextSpeed: number) {
  const previous = clampSpeed(shot.speed);
  const speed = clampSpeed(nextSpeed);
  if (previous === speed) return false;
  const scale = previous / speed;
  shot.speed = speed;
  shot.review_marks = shot.review_marks?.map((mark) => ({
    ...mark,
    offset_us: Math.max(0, Math.round(mark.offset_us * scale)),
  }));
  return true;
}

export function moveSelectedShots(project: Project, shotIds: string[], direction: -1 | 1) {
  const episode = activeEpisode(project);
  if (!episode || !shotIds.length) return false;
  const selected = new Set(shotIds);
  let moved = false;
  for (const scene of episode.scenes) {
    const order = direction === 1 ? [...scene.shots.keys()].reverse() : [...scene.shots.keys()];
    for (const index of order) {
      const shot = scene.shots[index];
      if (!selected.has(shot.id)) continue;
      const target = index + direction;
      if (target < 0 || target >= scene.shots.length) continue;
      if (selected.has(scene.shots[target].id)) continue;
      const [item] = scene.shots.splice(index, 1);
      scene.shots.splice(target, 0, item);
      moved = true;
    }
    scene.shots.forEach((shot, index) => {
      shot.number = index + 1;
    });
  }
  return moved;
}
