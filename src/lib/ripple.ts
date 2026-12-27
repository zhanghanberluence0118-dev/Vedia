import type { AssembledShot, EpisodeCut, Project, Scene, Shot } from "../types/vedia";
import { sameCut, snapshot } from "./cuts";
import { cutIndex, retainPiece } from "./split";
import { frameUs, nearestFrame } from "./time";
import { episodeLength, type Marks } from "./transport";

export interface RipplePlan {
  project: Project;
  marks: Marks;
  scenes: Scene[];
  safety: EpisodeCut;
  existing: boolean;
  startUs: number;
  endUs: number;
  total: number;
  removed: number;
  trimmed: number;
  reviews: number;
  music: number;
  selectedShotId: string;
}

// A mark on a cut means the exact cut, even if the clip length was not
// frame-aligned. Otherwise rounding can leave a tiny sliver on either edge.
function align(shots: AssembledShot[], time: number, frame: number, total: number) {
  const index = cutIndex(shots, time, frame);
  if (index > 0) return shots[index].timeline_start_us;
  const at = nearestFrame(time, frame);
  return at === nearestFrame(total, frame) ? total : Math.round(at * frame);
}

export function planRipple(
  project: Project,
  shots: AssembledShot[],
  marks: Marks,
): RipplePlan | { error: string } {
  const ep = project.episodes.find((ep) => ep.id === project.active_episode_id) ?? project.episodes[0];
  const total = episodeLength(shots);
  if (!ep || !total || marks.startUs == null || marks.endUs == null)
    return { error: "请先用 I 和 O 标记要删除的区间" };
  if (
    !Number.isSafeInteger(marks.startUs) ||
    !Number.isSafeInteger(marks.endUs) ||
    marks.startUs < 0 ||
    marks.endUs > total
  )
    return { error: "标记超出当前时间线，请重新设置入点和出点" };
  const frame = frameUs(project.settings.fps);
  const startUs = align(shots, marks.startUs, frame, total);
  const endUs = align(shots, marks.endUs, frame, total);
  if (startUs >= endUs) return { error: "标记区间不足一帧，请重新设置入点和出点" };
  if (startUs === 0 && endUs === total) return { error: "请至少保留一个镜头" };

  const scenes: Scene[] = [];
  let removed = 0,
    trimmed = 0,
    reviews = 0,
    index = 0;
  let before = "",
    after = "";
  for (const scene of ep.scenes) {
    const next: Shot[] = [];
    for (const shot of scene.shots) {
      const row = shots[index++];
      if (!row || row.shot_id !== shot.id) return { error: "时间线已变化，请重新标记" };
      const offset = row.timeline_start_us;
      const length = row.duration_us;
      const a = startUs - offset,
        b = endUs - offset;
      if (a >= length || b <= 0) {
        next.push(shot);
        if (a >= length) before = shot.id;
        else after ||= shot.id;
        continue;
      }
      if (a <= 0 && b >= length) removed++;
      else trimmed++;
      reviews += row.review_marks.length;
      if (a > 0) {
        const left = retainPiece(shot, row, 0, a, false);
        if ("error" in left) return { error: shot.title + " · " + left.error };
        next.push(left);
        before = left.id;
        reviews -= left.review_marks?.length ?? 0;
      }
      if (b < length) {
        // A suffix can keep its original IDs unless a prefix survived too.
        const right = retainPiece(shot, row, b, length, a > 0);
        if ("error" in right) return { error: shot.title + " · " + right.error };
        next.push(right);
        after ||= right.id;
        reviews -= right.review_marks?.length ?? 0;
      }
    }
    scenes.push({ ...scene, shots: next.map((shot, i) => ({ ...shot, number: i + 1 })) });
  }
  const selectedShotId = after || before;
  if (!selectedShotId) return { error: "请至少保留一个镜头" };
  const saved = ep.cuts?.find((cut) => sameCut(ep, cut));
  return {
    project,
    marks,
    startUs,
    endUs,
    total,
    scenes,
    selectedShotId,
    removed,
    trimmed,
    reviews,
    music: ep.bgm_clips.length,
    existing: !!saved,
    safety: saved ?? snapshot(ep, "波纹删除前 · " + new Date().toLocaleString()),
  };
}
