import type { AssembledShot, Project, ReviewMark, Shot, Take } from "../types/vedia";
import { shotLength } from "./cuts";
import { locateMark } from "./director";
import { frameUs, nearestFrame, uid } from "./time";
import { shotAt } from "./timeline";

type EditPoint = { time: number; sceneId: string; index: number };
type Problem = { error: string };
type TakeIds = Map<string, string>;
const continuation = " · 续";

function sourceShot(project: Project, row: AssembledShot) {
  const episode =
    project.episodes.find((ep) => ep.id === project.active_episode_id) ?? project.episodes[0];
  const scene = episode?.scenes.find((sc) => sc.id === row.scene_id);
  const index = scene?.shots.findIndex((s) => s.id === row.shot_id) ?? -1;
  return scene && index >= 0 ? { scene, index, shot: scene.shots[index] } : null;
}

// Only the selected takes affect duration. Never silently promote a candidate
// when a shorter voice ends before the picture.
function assembled(source: AssembledShot, shot: Shot, start: number): AssembledShot {
  const picture = shot.picture_takes.find((take) => take.id === shot.active_picture_id) ?? null;
  const voice = shot.voice_takes.find((take) => take.id === shot.active_voice_id) ?? null;
  return {
    ...source,
    shot_id: shot.id,
    timeline_start_us: start,
    duration_us: shotLength(shot, picture, voice),
    picture_take: picture,
    voice_take: voice,
    review_marks: shot.review_marks ?? [],
    transition_out: shot.transition_out ?? null,
  };
}

// Keep the source frame of each mark and the reason for an outstanding
// review. Moving a known voice past its end is not a manual replacement.
function rebaseMark(mark: ReviewMark, from: AssembledShot, to: AssembledShot, ids: TakeIds) {
  const origin = locateMark(from, mark);
  const delta = to.timeline_start_us - from.timeline_start_us;
  const offset = origin.time - to.timeline_start_us;
  const sourceShift = mark.offset_us - offset;
  const picture = mark.picture_id ? (ids.get(mark.picture_id) ?? mark.picture_id) : null;
  const voice =
    mark.voice_id === (from.voice_take?.id ?? null)
      ? (to.voice_take?.id ?? null)
      : mark.voice_id
        ? (ids.get(mark.voice_id) ?? mark.voice_id)
        : null;
  const updated = {
    ...mark,
    offset_us: offset,
    picture_id: picture,
    voice_id: voice,
    picture_in_us: picture ? mark.picture_in_us + sourceShift : 0,
    voice_in_us: !voice
      ? 0
      : !mark.voice_id
        ? (to.voice_take?.trim_in_us ?? 0)
        : mark.voice_in_us + (from.picture_take ? delta : sourceShift),
  };
  const moved = locateMark(to, updated);
  if (
    origin.time !== moved.time ||
    origin.reason !== moved.reason ||
    updated.picture_in_us < 0 ||
    updated.voice_in_us < 0
  )
    return null;
  return updated;
}

// Keep [start, end) in shot-local time. Final pieces keep unused tails of
// longer candidates, so a through-edit can be joined after a project reload.
export function retainPiece(
  source: Shot,
  row: AssembledShot,
  start: number,
  end: number,
  copy: boolean,
): Shot | Problem {
  const length = end - start;
  const min = row.picture_take || row.voice_take ? 100000 : 500000;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > row.duration_us ||
    length < min
  )
    return { error: min === 100000 ? "每段至少保留 0.1 秒" : "无素材的镜头每段至少保留 0.5 秒" };
  const ids: TakeIds = new Map();
  const trim = (takes: Take[]) =>
    takes.flatMap((take) => {
      const trim_in_us = take.trim_in_us + start;
      if (trim_in_us >= take.trim_out_us) return [];
      const trim_out_us =
        end === row.duration_us ? take.trim_out_us : Math.min(take.trim_out_us, take.trim_in_us + end);
      const id = copy ? uid() : take.id;
      ids.set(take.id, id);
      return [{ ...take, id, trim_in_us, trim_out_us }];
    });
  const shot: Shot = {
    ...source,
    id: copy ? uid() : source.id,
    title: copy ? source.title + continuation : source.title,
    picture_takes: trim(source.picture_takes),
    voice_takes: trim(source.voice_takes),
    active_picture_id: source.active_picture_id ? (ids.get(source.active_picture_id) ?? null) : null,
    active_voice_id: source.active_voice_id ? (ids.get(source.active_voice_id) ?? null) : null,
    fallback_duration_us: length,
    review_marks: [],
    transition_out: end === row.duration_us ? source.transition_out : undefined,
  };
  const next = assembled(row, shot, row.timeline_start_us + start);
  if (next.duration_us !== length) return { error: "素材时长不足，请检查镜头裁剪范围" };
  for (const mark of row.review_marks) {
    const offset = locateMark(row, mark).time - row.timeline_start_us;
    if (offset < start || offset >= end) continue;
    const updated = start ? rebaseMark(mark, row, next, ids) : mark;
    if (!updated) return { error: "批注位置无法保留，请先复核该镜头的批注" };
    shot.review_marks!.push(updated);
  }
  return shot;
}

export function splitAt(
  project: Project,
  shots: AssembledShot[],
  playheadUs: number,
): (EditPoint & { left: Shot; right: Shot }) | Problem {
  const frame = frameUs(project.settings.fps);
  const time = Math.round(nearestFrame(playheadUs, frame) * frame);
  const row = shots[shotAt(shots, playheadUs)];
  if (
    !row ||
    !Number.isSafeInteger(time) ||
    time <= row.timeline_start_us ||
    time >= row.timeline_start_us + row.duration_us
  )
    return { error: "请将播放头放到镜头内部再分割" };
  const found = sourceShot(project, row);
  if (!found) return { error: "找不到要分割的镜头" };
  const cut = time - row.timeline_start_us;
  const left = retainPiece(found.shot, row, 0, cut, false);
  if ("error" in left) return left;
  const right = retainPiece(found.shot, row, cut, row.duration_us, true);
  if ("error" in right) return right;
  // Restore the original fallback after joining a cut through active media.
  if (row.picture_take || row.voice_take) left.fallback_duration_us = found.shot.fallback_duration_us;
  return { time, sceneId: row.scene_id, index: found.index, left, right };
}

function sameMetadata(a: Take, b: Take) {
  return (
    a.asset_id === b.asset_id &&
    a.label === b.label &&
    a.rating === b.rating &&
    a.note === b.note &&
    a.created_at === b.created_at &&
    a.volume === b.volume &&
    !!a.muted === !!b.muted
  );
}

function joinTakes(left: Take[], right: Take[], duration: number, ids: TakeIds): Take[] | null {
  // The same source may occur more than once. Require a unique one-to-one
  // match even for unselected alternatives before removing the right shot.
  const ends = new Map<string, number>();
  for (const tail of right) {
    const matching = left.filter(
      (head) =>
        sameMetadata(head, tail) &&
        head.trim_out_us - head.trim_in_us === duration &&
        head.trim_out_us === tail.trim_in_us,
    );
    if (matching.length !== 1 || ends.has(matching[0].id)) return null;
    const id = matching[0].id;
    ids.set(tail.id, id);
    ends.set(id, tail.trim_out_us);
  }
  // Orphaned candidates that end at or before the cut live only on the left.
  if (left.some((head) => head.trim_out_us - head.trim_in_us > duration)) return null;
  return left.map((head) => ({ ...head, trim_out_us: ends.get(head.id) ?? head.trim_out_us }));
}

export function cutIndex(shots: AssembledShot[], time: number, frame: number) {
  if (shots.length < 2) return -1;
  const i = shotAt(shots, time);
  for (const index of [i, i + 1]) {
    if (
      index > 0 &&
      index < shots.length &&
      nearestFrame(shots[index].timeline_start_us, frame) === nearestFrame(time, frame)
    )
      return index;
  }
  return -1;
}

export function joinAt(
  project: Project,
  shots: AssembledShot[],
  playheadUs: number,
): (EditPoint & { shot: Shot }) | Problem {
  const next = cutIndex(shots, playheadUs, frameUs(project.settings.fps));
  if (next < 1) return { error: "请先定位到相邻镜头的切点" };
  const a = shots[next - 1],
    b = shots[next],
    time = b.timeline_start_us;
  const found = sourceShot(project, a);
  const right = found?.scene.shots[found.index + 1];
  if (!found || !right || right.id !== b.shot_id) return { error: "只能合并同一场次内的相邻镜头" };
  const left = found.shot;
  if (
    (right.title !== left.title && right.title !== left.title + continuation) ||
    left.picture_description !== right.picture_description ||
    left.dialogue_text !== right.dialogue_text ||
    left.subtitle_enabled !== right.subtitle_enabled
  )
    return { error: "两侧的标题、描述、台词或字幕设置不同，无法合并" };
  const ids: TakeIds = new Map();
  const picture = joinTakes(left.picture_takes, right.picture_takes, a.duration_us, ids);
  const voice = joinTakes(left.voice_takes, right.voice_takes, a.duration_us, ids);
  if (!picture || !voice) return { error: "画面或配音版本不连续，请检查裁剪、音量、星标和备注" };
  const selected = (id: string | null) => (id ? ids.get(id) : null);
  if (
    selected(right.active_picture_id) !== left.active_picture_id ||
    (right.active_voice_id && selected(right.active_voice_id) !== left.active_voice_id) ||
    (!right.active_voice_id &&
      a.voice_take &&
      voice.some((t) => t.id === a.voice_take?.id && t.trim_out_us - t.trim_in_us > a.duration_us))
  )
    return { error: "两侧选用的版本不同，请先恢复连续版本" };
  const shot: Shot = {
    ...left,
    picture_takes: picture,
    voice_takes: voice,
    fallback_duration_us:
      a.picture_take || a.voice_take ? left.fallback_duration_us : a.duration_us + b.duration_us,
    review_marks: [...a.review_marks],
    transition_out: right.transition_out,
  };
  const merged = assembled(a, shot, a.timeline_start_us);
  if (merged.duration_us !== a.duration_us + b.duration_us)
    return { error: "合并将改变总时长，请检查两侧版本" };
  const error = "合并会改变批注位置，请先复核两侧批注";
  for (const mark of a.review_marks) {
    const before = locateMark(a, mark),
      after = locateMark(merged, mark);
    if (before.time !== after.time || before.reason !== after.reason) return { error };
  }
  for (const mark of b.review_marks) {
    const updated = rebaseMark(mark, b, merged, ids);
    if (!updated) return { error };
    shot.review_marks!.push(updated);
  }
  return { sceneId: a.scene_id, index: found.index, shot, time };
}
