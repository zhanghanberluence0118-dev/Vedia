import type { Asset, Project } from "../types/vedia";
import { filenameSort, type Usage } from "./mediaManager";
import type { ShotAsset } from "./folderImport";

export type LibraryFilter = "all" | "offline" | "live" | "unused" | Asset["kind"];
export type LibrarySort = "imported" | "name" | "duration" | "usage";
type Index = ReadonlyMap<string, Usage[]>;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

export function libraryMatches(
  assets: readonly Asset[],
  usage: Index,
  missing: ReadonlySet<string> | null,
  query: string,
  filter: LibraryFilter,
  sort: LibrarySort,
) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  const count = (a: Asset) => usage.get(a.id)?.length ?? 0;
  const rows = assets.filter((a) => {
    const uses = usage.get(a.id) ?? [];
    if (filter === "offline" && !missing?.has(a.id)) return false;
    if (filter === "unused" && uses.length) return false;
    if (filter === "live" && !uses.some((u) => !u.cut && u.active)) return false;
    if ((filter === "video" || filter === "image" || filter === "audio") && filter !== a.kind)
      return false;
    if (!terms.length) return true;
    const path = /^(blob|offline):/i.test(a.source_path) ? "" : a.source_path;
    const text = normalize(
      [a.file_name, path, ...uses.map((u) => u.label + " " + u.detail)].join("\n"),
    );
    return terms.every((t) => text.includes(t));
  });
  if (sort === "name") rows.sort((a, b) => filenameSort.compare(a.file_name, b.file_name));
  if (sort === "duration") rows.sort((a, b) => b.duration_us - a.duration_us);
  if (sort === "usage") rows.sort((a, b) => count(b) - count(a));
  return rows;
}

// Reuse is about the actual local source, not a display name. Two independent
// files can share a basename, while several asset IDs can point at one source.
export function reuseSelection(project: Project, ids: readonly string[], asset: Asset) {
  const slot = asset.kind === "audio" ? "voice" : "picture";
  const selected = new Set(ids);
  const same = new Set(
    project.assets
      .filter((a) => a.id === asset.id || a.source_path === asset.source_path)
      .map((a) => a.id),
  );
  const jobs: ShotAsset[] = [];
  let filled = 0,
    already = 0,
    title = "";
  const episode = project.episodes.find((ep) => ep.id === project.active_episode_id);
  for (const scene of episode?.scenes ?? []) {
    for (const shot of scene.shots) {
      if (!selected.has(shot.id)) continue;
      title = shot.title;
      const takes = slot === "picture" ? shot.picture_takes : shot.voice_takes;
      if (takes.some((t) => same.has(t.asset_id))) {
        already++;
        continue;
      }
      if (!takes.length) filled++;
      jobs.push({ asset, shotId: shot.id, slot, reused: true });
    }
  }
  return { jobs, filled, already, title, slot };
}
