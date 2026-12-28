import type { Asset, BgmClip, Project, Take } from "../types/vedia";

export const MIN_CLIP_US = 100_000;

export interface ClampResult {
  trim_in_us: number;
  trim_out_us: number;
  clamped: boolean;
}

export interface RelinkReport {
  clamped: boolean;
  messages: string[];
}

export function clampRange(trimInUs: number, trimOutUs: number, durationUs: number): ClampResult {
  const duration = Math.max(0, durationUs);
  let trimIn = Math.max(0, trimInUs);
  let trimOut = Math.max(trimIn, trimOutUs);
  let clamped = false;

  if (duration < MIN_CLIP_US) {
    return { trim_in_us: 0, trim_out_us: duration, clamped: trimIn !== 0 || trimOut !== duration };
  }

  if (trimOut > duration) {
    trimOut = duration;
    clamped = true;
  }
  if (trimIn >= trimOut) {
    trimIn = Math.max(0, trimOut - MIN_CLIP_US);
    clamped = true;
  }
  if (trimOut - trimIn < MIN_CLIP_US) {
    trimIn = Math.max(0, trimOut - MIN_CLIP_US);
    if (trimOut - trimIn < MIN_CLIP_US) {
      trimOut = Math.min(duration, trimIn + MIN_CLIP_US);
    }
    clamped = true;
  }
  if (trimIn !== trimInUs || trimOut !== trimOutUs) clamped = true;
  return { trim_in_us: trimIn, trim_out_us: trimOut, clamped };
}

export function clampTake(take: Take, durationUs: number): { take: Take; clamped: boolean } {
  const next = clampRange(take.trim_in_us, take.trim_out_us, durationUs);
  return {
    take: { ...take, trim_in_us: next.trim_in_us, trim_out_us: next.trim_out_us },
    clamped: next.clamped,
  };
}

export function clampBgm(clip: BgmClip, durationUs: number): { clip: BgmClip; clamped: boolean } {
  const next = clampRange(clip.trim_in_us, clip.trim_out_us, durationUs);
  return {
    clip: { ...clip, trim_in_us: next.trim_in_us, trim_out_us: next.trim_out_us },
    clamped: next.clamped,
  };
}

function mapTakes(takes: Take[], assetId: string, durationUs: number, report: RelinkReport): Take[] {
  return takes.map((take) => {
    if (take.asset_id !== assetId) return take;
    const next = clampTake(take, durationUs);
    if (next.clamped) {
      report.clamped = true;
      report.messages.push(
        `「${take.label}」裁剪已夹紧到 ${((next.take.trim_out_us - next.take.trim_in_us) / 1e6).toFixed(2)} 秒`,
      );
    }
    return next.take;
  });
}

/** Relink keeps the asset id and every take/cut parameter, clamping only when the new file is shorter. */
export function relinkAssetInProject(
  project: Project,
  assetId: string,
  replacement: Asset,
): { project: Project; report: RelinkReport } {
  const next: Project = structuredClone(project);
  const index = next.assets.findIndex((asset) => asset.id === assetId);
  if (index < 0) {
    return { project: next, report: { clamped: false, messages: ["找不到要重链的素材。"] } };
  }
  next.assets[index] = { ...replacement, id: assetId };
  const report: RelinkReport = { clamped: false, messages: [] };
  const duration = replacement.duration_us;

  for (const episode of next.episodes) {
    const contents = [episode, ...(episode.cuts ?? [])];
    for (const content of contents) {
      for (const scene of content.scenes) {
        for (const shot of scene.shots) {
          shot.picture_takes = mapTakes(shot.picture_takes, assetId, duration, report);
          shot.voice_takes = mapTakes(shot.voice_takes, assetId, duration, report);
        }
      }
      content.bgm_clips = content.bgm_clips.map((clip) => {
        if (clip.asset_id !== assetId) return clip;
        const clamped = clampBgm(clip, duration);
        if (clamped.clamped) {
          report.clamped = true;
          report.messages.push(`配乐「${clip.label}」裁剪已按新素材时长夹紧`);
        }
        return clamped.clip;
      });
    }
  }

  if (report.clamped) {
    report.messages.unshift("新素材较短，已保留原裁剪意图并做安全夹紧。字幕、音量、备注等参数未改动。");
  }
  return { project: next, report };
}

export function replaceTakeAsset(
  take: Take,
  replacement: Asset,
): { take: Take; clamped: boolean } {
  const next = clampTake({ ...take, asset_id: replacement.id }, replacement.duration_us);
  return next;
}

export function sanitizeProjectForSave(project: Project): Project {
  const next = structuredClone(project);
  next.schema_version = 2;
  for (const asset of next.assets) {
    const thumb = asset.thumbnail_path ?? "";
    if (thumb.startsWith("data:") || thumb.startsWith("blob:")) {
      asset.thumbnail_path = null;
    }
    if (asset.fps == null || asset.fps === "") {
      delete asset.fps;
    }
  }
  return next;
}

export function projectJsonHasHeavyCache(json: string): boolean {
  return /data:image\//i.test(json) || /"thumbnail_data"/i.test(json) || /"probe_cache"/i.test(json);
}
