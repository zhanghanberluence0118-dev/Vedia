import { classifyMediaRole, fileStem, pairingKey, type MediaRole } from "./pairing";
import type { Asset, Project } from "../types/vedia";

export type BinKindFilter = "all" | MediaRole;
export type BinViewMode = "grid" | "list";

export interface BinItem {
  asset: Asset;
  role: MediaRole;
  usage: number;
  missing: boolean;
  shotNumbers: number[];
}

export function assetRole(asset: Asset, project: Project): MediaRole {
  const usedAsBgm = project.episodes.some(
    (episode) =>
      episode.bgm_clips.some((clip) => clip.asset_id === asset.id) ||
      (episode.cuts ?? []).some((cut) => cut.bgm_clips.some((clip) => clip.asset_id === asset.id)),
  );
  if (usedAsBgm) return "music";
  return classifyMediaRole(asset.file_name, asset.kind);
}

/** Timeline usage: active picture/voice of each shot plus BGM clips in the given episode. */
export function timelineUsageCount(project: Project, assetId: string, episodeId?: string): number {
  const episode =
    project.episodes.find((item) => item.id === (episodeId ?? project.active_episode_id)) ??
    project.episodes[0];
  if (!episode) return 0;
  let count = 0;
  for (const scene of episode.scenes) {
    for (const shot of scene.shots) {
      const picture = shot.picture_takes.find((take) => take.id === shot.active_picture_id);
      const voice = shot.voice_takes.find((take) => take.id === shot.active_voice_id);
      if (picture?.asset_id === assetId) count += 1;
      if (voice?.asset_id === assetId) count += 1;
    }
  }
  count += episode.bgm_clips.filter((clip) => clip.asset_id === assetId).length;
  return count;
}

export function shotNumbersUsingAsset(project: Project, assetId: string): number[] {
  const episode =
    project.episodes.find((item) => item.id === project.active_episode_id) ?? project.episodes[0];
  if (!episode) return [];
  const numbers: number[] = [];
  for (const scene of episode.scenes) {
    for (const shot of scene.shots) {
      const picture = shot.picture_takes.find((take) => take.id === shot.active_picture_id);
      const voice = shot.voice_takes.find((take) => take.id === shot.active_voice_id);
      const used =
        picture?.asset_id === assetId ||
        voice?.asset_id === assetId ||
        shot.picture_takes.some((take) => take.asset_id === assetId) ||
        shot.voice_takes.some((take) => take.asset_id === assetId);
      if (used) numbers.push(shot.number);
    }
  }
  return numbers;
}

export function usageLabel(count: number): string {
  return count > 0 ? `已入轨 ${count} 次` : "未使用";
}

export function buildBinItems(project: Project, missingIds: Set<string> = new Set()): BinItem[] {
  return project.assets.map((asset) => ({
    asset,
    role: assetRole(asset, project),
    usage: timelineUsageCount(project, asset.id),
    missing: missingIds.has(asset.id),
    shotNumbers: shotNumbersUsingAsset(project, asset.id),
  }));
}

export function filterBinItems(
  items: BinItem[],
  kind: BinKindFilter,
  query: string,
): BinItem[] {
  const needle = query.trim().toLowerCase();
  return items.filter((item) => {
    if (kind !== "all" && item.role !== kind) return false;
    if (!needle) return true;
    const name = item.asset.file_name.toLowerCase();
    const stem = fileStem(item.asset.file_name).toLowerCase();
    const key = pairingKey(item.asset.file_name).toLowerCase();
    if (name.includes(needle) || stem.includes(needle) || key.includes(needle)) return true;
    const shotQuery = needle.replace(/^镜头\s*/, "").replace(/^shot\s*/, "");
    if (/^\d+$/.test(shotQuery) && item.shotNumbers.includes(Number(shotQuery))) return true;
    if (item.shotNumbers.some((num) => `镜头${num}`.includes(needle) || String(num) === needle)) {
      return true;
    }
    return false;
  });
}

export function formatResolution(asset: Asset): string {
  if (asset.width && asset.height) return `${asset.width}×${asset.height}`;
  return "—";
}

export function formatFps(asset: Asset): string {
  if (!asset.fps) return "—";
  const [n, d = "1"] = asset.fps.split("/");
  const num = Number(n);
  const den = Number(d) || 1;
  if (!num) return asset.fps;
  const value = num / den;
  return Number.isInteger(value) ? `${value} fps` : `${value.toFixed(2)} fps`;
}

export function formatDuration(durationUs: number): string {
  return `${(Math.max(0, durationUs) / 1_000_000).toFixed(2)}s`;
}
