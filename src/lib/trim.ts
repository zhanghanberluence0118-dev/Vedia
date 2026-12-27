import type { AssembledShot, Project } from "../types/vedia";
import { nearestFrame, frameUs } from "./time";
import { shotAt } from "./timeline";

export type TrimRequest = { project: Project; time: number; mode: "roll" | "slip"; frames: number };

function withPicture(shot?: AssembledShot) {
  const take = shot?.picture_take,
    asset = shot?.picture_asset;
  if (
    !shot ||
    !take ||
    !asset ||
    asset.kind !== "video" ||
    take.trim_in_us < 0 ||
    take.trim_out_us > asset.duration_us ||
    take.trim_out_us - take.trim_in_us !== shot.duration_us
  )
    return;
  return { shot, take, asset };
}
function trimDelta(origin: number, step: number, frame: number) {
  const delta = Math.sign(step) * Math.round(Math.abs(step) * frame);
  const goal = nearestFrame(origin, frame) + step;
  // At half-frame ties the microsecond-rounded delta may land on the
  // wrong side by a fraction of a microsecond. Correct that one unit only.
  const correction = goal - nearestFrame(origin + delta, frame);
  return delta + correction;
}

export function trimPlan(shots: AssembledShot[], request: TrimRequest) {
  const { project, time, mode, frames } = request;
  const frame = frameUs(project.settings.fps);
  const i = shotAt(shots, time);
  const current = shots[i];
  if (!current) return { error: "请先添加画面素材。" };
  const roll = mode === "roll";
  const prev =
    i > 0 &&
    (i === shots.length - 1 ||
      time - current.timeline_start_us <= shots[i + 1].timeline_start_us - time);
  const index = !roll ? i : prev ? i - 1 : i;
  const a = withPicture(shots[index]);
  const b = roll ? withPicture(shots[index + 1]) : a;
  if (!a || !b)
    return { error: roll ? "滚动修剪需要切点两侧都有视频。" : "滑移需要当前镜头已选用视频。" };
  const before = roll ? Math.min(a.shot.duration_us - 100000, b.take.trim_in_us) : a.take.trim_in_us;
  const after = roll
    ? Math.min(b.shot.duration_us - 100000, a.asset.duration_us - a.take.trim_out_us)
    : a.asset.duration_us - a.take.trim_out_us;
  const origin = roll ? b.shot.timeline_start_us : a.take.trim_in_us;
  const shift = (n: number) => trimDelta(origin, n, frame);
  const capacity = (us: number) => Math.max(0, Math.ceil((us + 0.5) / frame) - 1);
  let min = -capacity(before),
    max = capacity(after);
  if (min < 0 && shift(min) < -before) min++;
  if (max > 0 && shift(max) > after) max--;
  if (!Number.isSafeInteger(frames) || frames < min || frames > max)
    return { error: "已超出可用素材范围。" };
  const delta = shift(frames);
  const at = roll ? origin + delta : a.shot.timeline_start_us;
  const last = (end: number) => Math.max(0, end - Math.round(frame));
  const left = roll ? last(a.take.trim_out_us + delta) : a.take.trim_in_us + delta;
  const right = roll ? b.take.trim_in_us + delta : last(a.take.trim_out_us + delta);
  return { a, b, min, max, delta, at, left, right, roll };
}
