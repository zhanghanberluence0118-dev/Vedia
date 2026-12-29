import type { Asset, Project, Scene, Shot } from "../types/vedia";
import { addImports } from "./folderImport";
import { shotLength } from "./cuts";
import { frameUs, nearestFrame, uid } from "./time";

export type BoardDestination = "scene" | "following" | "versions";

export interface BoardSettings {
  destination: BoardDestination;
  title: string;
  seconds: number;
  matchShotLength: boolean;
}

export function boardTiming(seconds: number, fps: string) {
  if (!Number.isFinite(seconds) || seconds < 0.1 || seconds > 60)
    throw Error("自定时长应在 0.1 至 60 秒之间。");
  const step = frameUs(fps);
  const frames = Math.max(Math.ceil(100_000 / step), nearestFrame(Math.round(seconds * 1e6), step));
  const duration = Math.round(frames * step);
  if (!Number.isSafeInteger(duration) || duration < 100000 || duration > 61_000_000)
    throw Error("工程帧率不适用于该时长。");
  return { frames, duration };
}

function lonePlaceholder(scenes: Scene[]) {
  const sc = scenes[0],
    shot = sc?.shots[0];
  return !!(
    scenes.length === 1 &&
    sc.title === "第 1 场" &&
    sc.number === 1 &&
    sc.shots.length === 1 &&
    shot.number === 1 &&
    shot.title === "镜头 1" &&
    !shot.dialogue_text &&
    !shot.picture_description &&
    !shot.picture_takes.length &&
    !shot.voice_takes.length &&
    !shot.review_marks?.length &&
    shot.subtitle_enabled &&
    shot.fallback_duration_us === 3_000_000
  );
}

export function boardTargets(project: Project, selected: string | null) {
  const episode = project.episodes.find((ep) => ep.id === project.active_episode_id);
  if (!episode) throw Error("请选择有效的分集。");
  const list = episode.scenes.flatMap((sc) => sc.shots);
  const start = list.findIndex((shot) => shot.id === selected);
  const fresh = !episode.bgm_clips.length && lonePlaceholder(episode.scenes);
  const remaining = start < 0 ? [] : list.slice(start);
  return { remaining, fresh, episode };
}

export function boardPlan(
  project: Project,
  selected: string | null,
  count: number,
  settings: BoardSettings,
) {
  if (!Number.isSafeInteger(count) || count <= 0 || count > 100)
    throw Error("请选择 1 至 100 格画面。");
  const { remaining, fresh, episode } = boardTargets(project, selected);
  const { destination, title, seconds, matchShotLength } = settings;
  const create = destination === "scene";
  if (!create && !remaining.length) throw Error("请先选择目标镜头。");
  if (destination === "following" && count > remaining.length)
    throw Error("从当前镜头起只有 " + remaining.length + " 镜。可少选几格，或改用新建场次。");
  const targets = create
    ? []
    : Array.from({ length: count }, (_, i) => remaining[destination === "following" ? i : 0]);
  const timing = !create && matchShotLength ? null : boardTiming(seconds, project.settings.fps);
  const durations = timing
    ? Array<number>(count).fill(timing.duration)
    : targets.map((shot) =>
        shotLength(
          shot,
          shot.picture_takes.find((t) => t.id === shot.active_picture_id),
          shot.voice_takes.find((t) => t.id === shot.active_voice_id),
        ),
      );
  const name = title.trim() || "第 " + (fresh ? 1 : episode.scenes.length + 1) + " 场";
  return { create, fresh, name, durations, targets, timing };
}

function makeShot(number: number, duration: number): Shot {
  return {
    id: uid(),
    number,
    title: "镜头 " + number,
    picture_description: "",
    dialogue_text: "",
    subtitle_enabled: true,
    fallback_duration_us: duration,
    picture_takes: [],
    voice_takes: [],
    active_picture_id: null,
    active_voice_id: null,
  };
}

// Only called inside one Immer transaction. The preview and commit use the
// same target resolver. Never replace a real shot, its notes, or a chosen take.
export function placeBoard(
  project: Project,
  selected: string | null,
  settings: BoardSettings,
  assets: Asset[],
) {
  const plan = boardPlan(project, selected, assets.length, settings);
  const ep = project.episodes.find((e) => e.id === project.active_episode_id)!;
  const seen = new Set(project.assets.map((a) => a.id));
  for (const asset of assets) {
    if (
      !asset.id ||
      seen.has(asset.id) ||
      asset.kind !== "image" ||
      !asset.source_path ||
      !asset.file_name ||
      asset.has_audio
    )
      throw Error("分镜素材不完整或重复，请重新提取。");
    seen.add(asset.id);
  }
  let shots = plan.targets;
  if (plan.create) {
    shots = plan.durations.map((duration, i) => makeShot(i + 1, duration));
    if (plan.fresh) {
      const scene = ep.scenes[0];
      shots[0].id = scene.shots[0].id;
      scene.title = plan.name;
      scene.shots = shots;
    } else {
      ep.scenes.push({ id: uid(), number: ep.scenes.length + 1, title: plan.name, shots });
    }
  }
  addImports(
    project,
    assets.map((asset, i) => ({
      asset: { ...asset, duration_us: plan.durations[i] },
      slot: "picture",
      shotId: shots[i].id,
      reused: false,
    })),
  );
  return shots[0].id;
}
