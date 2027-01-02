import type { Asset, Project } from "../types/vedia";
import { formatTimecode } from "./time";

export const kinds = { video: "视频", image: "图片", audio: "音频" };
export const basename = (path: string) => path.split(/[\\/]/).pop() ?? "";
export const filenameSort = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "variant" });

export interface Usage {
  episode: string;
  cut?: string;
  shot?: string;
  onset?: number;
  label: string;
  detail: string;
  active: boolean;
  end: number;
  audio: boolean;
}

export function mediaIndex(project: Project) {
  const index = new Map<string, Usage[]>();
  const add = (id: string, use: Usage) => {
    const uses = index.get(id) ?? [];
    uses.push(use);
    index.set(id, uses);
  };
  for (const episode of project.episodes) {
    for (const section of [episode, ...(episode.cuts ?? [])]) {
      const cut = "name" in section ? section.name || "未命名方案" : undefined;
      const base = { episode: episode.id, cut };
      const label = episode.title + (cut ? " · 方案「" + cut + "」" : "");
      for (const scene of section.scenes)
        for (const shot of scene.shots) {
          for (const [kind, list, current] of [
            ["画面", shot.picture_takes, shot.active_picture_id],
            ["配音", shot.voice_takes, shot.active_voice_id],
          ] as const)
            for (const take of list) {
              add(take.asset_id, {
                ...base,
                label,
                shot: shot.id,
                active: take.id === current,
                detail: [scene.title, shot.title, kind + " " + take.label].join(" · "),
                end: take.trim_out_us,
                audio: kind === "配音",
              });
            }
        }
      for (const music of section.bgm_clips)
        add(music.asset_id, {
          ...base,
          label,
          detail: "配乐 · " + music.label + " · " + formatTimecode(music.timeline_start_us),
          onset: music.timeline_start_us,
          end: music.trim_out_us,
          active: !music.muted,
          audio: true,
        });
    }
  }
  return index;
}

export function validMedia(asset: Asset) {
  return (
    !!asset &&
    Boolean(asset.id && asset.file_name && asset.source_path) &&
    Number.isSafeInteger(asset.duration_us) &&
    asset.duration_us >= 100_000 &&
    (asset.kind === "audio"
      ? asset.has_audio
      : (asset.kind === "video" || asset.kind === "image") &&
        Number.isInteger(asset.width) &&
        (asset.width ?? 0) > 0 &&
        Number.isInteger(asset.height) &&
        (asset.height ?? 0) > 0)
  );
}

/** A still has no physical end. Keep the edit's source span when replacing
 * an image imported with a different default hold time. */
export function replacementFor(original: Asset, source: Asset): Asset {
  return {
    ...source,
    id: original.id,
    origin: source.origin ?? original.origin ?? { provider: "local" },
    duration_us:
      original.kind === "image" && source.kind === "image" ? original.duration_us : source.duration_us,
  };
}

export function replacementIssue(original: Asset, candidate: Asset, usage: Usage[]) {
  if (!validMedia(candidate)) return "无法确认媒体参数或时长不足 0.1 秒";
  if (original.kind !== candidate.kind) return "媒体类型不符，需要" + kinds[original.kind];
  if ((original.has_audio || usage.some((u) => u.audio)) && !candidate.has_audio)
    return "候选文件缺少必需的音轨";
  const end = usage.reduce((max, u) => Math.max(max, u.end), 0);
  if (candidate.duration_us < end) return "素材过短，所有分集和方案至少需要 " + formatTimecode(end);
  return "";
}

export interface LinkRow {
  original: Asset;
  path?: string;
  issue?: string;
  candidate?: Asset;
  selected: boolean;
}

// Matching is exact (including case and suffix). Refuse both directions of
// ambiguity: multiple candidates and multiple originals bearing one name.
export function matchLinks(project: Project, missing: Set<string>, paths: string[]): LinkRow[] {
  const pool = new Map<string, Set<string>>();
  const origins = new Map<string, Set<string>>();
  const occupied = new Set<string>();
  for (const path of paths) {
    const key = basename(path);
    const options = pool.get(key) ?? new Set<string>();
    options.add(path);
    pool.set(key, options);
  }
  for (const a of project.assets) {
    if (!missing.has(a.id)) {
      occupied.add(a.source_path);
      continue;
    }
    const sources = origins.get(a.file_name) ?? new Set<string>();
    sources.add(a.source_path);
    origins.set(a.file_name, sources);
  }
  return project.assets
    .filter((a) => missing.has(a.id))
    .map((original) => {
      const candidates = pool.get(original.file_name);
      const path = candidates?.size === 1 ? [...candidates][0] : undefined;
      const issue = !candidates
        ? "没有同名文件"
        : candidates.size !== 1
          ? "目录中有多个同名文件"
          : (origins.get(original.file_name)?.size ?? 0) > 1
            ? "不同原片同名，请逐项指定"
            : path && occupied.has(path)
              ? "该文件已被其他在线素材使用"
              : "";
      return { original, path, issue, selected: false };
    });
}

export function sameMedia(a: Asset, b: Asset) {
  return (
    a.source_path === b.source_path &&
    a.kind === b.kind &&
    a.duration_us === b.duration_us &&
    a.width === b.width &&
    a.height === b.height &&
    a.has_audio === b.has_audio
  );
}
