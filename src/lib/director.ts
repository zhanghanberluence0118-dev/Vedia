import type { AssembledShot, ReviewMark } from "../types/vedia";
import { uid } from "./time";

export function anchor(shot: AssembledShot, time: number) {
  return {
    offset_us: Math.max(
      0,
      Math.min(shot.duration_us - 1, Math.round(time - shot.timeline_start_us)),
    ),
    picture_id: shot.picture_take?.id ?? null,
    voice_id: shot.voice_take?.id ?? null,
    picture_in_us: shot.picture_take?.trim_in_us ?? 0,
    voice_in_us: shot.voice_take?.trim_in_us ?? 0,
  };
}

export function newMark(shot: AssembledShot, time: number): ReviewMark {
  return {
    id: uid(),
    category: "接戏",
    text: "",
    redo: false,
    resolved: false,
    ...anchor(shot, time),
  };
}

// Track the source frame while the same take is active. On replacement, the
// previous shot-relative time is only a suggestion until the director confirms it.
export function locateMark(shot: AssembledShot, mark: ReviewMark) {
  const current = anchor(shot, shot.timeline_start_us);
  const samePicture = current.picture_id === mark.picture_id;
  const sameVoice = current.voice_id === mark.voice_id;
  const pictureShift = mark.picture_in_us - current.picture_in_us;
  const voiceShift = mark.voice_in_us - current.voice_in_us;
  const delta = mark.picture_id
    ? samePicture
      ? pictureShift
      : 0
    : !current.picture_id && sameVoice
      ? voiceShift
      : 0;
  const offset = mark.offset_us + delta;
  const outside = offset < 0 || offset >= shot.duration_us;
  const reason = outside
    ? "原位置已裁掉"
    : !samePicture
      ? "画面已更换"
      : !sameVoice
        ? "配音已更换"
        : current.voice_id && voiceShift !== delta
          ? "配音位置已变"
          : "";
  const time = shot.timeline_start_us + Math.min(shot.duration_us - 1, Math.max(0, offset));
  return { shot, mark, time, reason };
}

export type ReviewItem = ReturnType<typeof locateMark>;

export function reviewItems(shots: AssembledShot[]) {
  return shots
    .flatMap((shot) => shot.review_marks.map((mark) => locateMark(shot, mark)))
    .sort((a, b) => a.time - b.time);
}
