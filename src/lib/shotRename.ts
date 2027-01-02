import type { Episode, Project, Shot } from "../types/vedia";

export type RenameScope = "episode" | "selection";
export type RenamePattern = "scene-shot" | "episode-shot" | "custom";

export interface RenameRule {
  pattern: RenamePattern;
  prefix: string;
  start: number;
  pad: number;
  scenePad: number;
  keepTitle: boolean;
}

export interface RenamePreviewRow {
  shotId: string;
  scene: number;
  shot: number;
  before: string;
  after: string;
  selected: boolean;
}

export const defaultRenameRule: RenameRule = {
  pattern: "scene-shot",
  prefix: "S",
  start: 1,
  pad: 2,
  scenePad: 2,
  keepTitle: false,
};

function pad(value: number, width: number) {
  const size = Math.max(1, Math.min(6, Math.floor(width) || 1));
  return String(Math.max(0, Math.floor(value))).padStart(size, "0");
}

function cleanPrefix(prefix: string) {
  return prefix.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 12);
}

export function normalizeRule(rule: Partial<RenameRule> = {}): RenameRule {
  const pattern: RenamePattern =
    rule.pattern === "episode-shot" || rule.pattern === "custom" ? rule.pattern : "scene-shot";
  return {
    pattern,
    prefix: cleanPrefix(rule.prefix ?? (pattern === "episode-shot" ? "EP" : "S")),
    start: Number.isInteger(rule.start) && rule.start! >= 0 ? rule.start! : 1,
    pad: Number.isInteger(rule.pad) ? Math.max(1, Math.min(6, rule.pad!)) : pattern === "episode-shot" ? 3 : 2,
    scenePad: Number.isInteger(rule.scenePad) ? Math.max(1, Math.min(4, rule.scenePad!)) : 2,
    keepTitle: !!rule.keepTitle,
  };
}

export function formatShotCode(
  rule: RenameRule,
  episodeNumber: number,
  sceneNumber: number,
  sequence: number,
) {
  const next = normalizeRule(rule);
  if (next.pattern === "episode-shot")
    return `${next.prefix}${pad(episodeNumber, next.scenePad)}-${pad(sequence, next.pad)}`;
  if (next.pattern === "custom") return `${next.prefix}${pad(sequence, next.pad)}`;
  return `${next.prefix}${pad(sceneNumber, next.scenePad)}-${pad(sequence, next.pad)}`;
}

function activeEpisode(project: Project): Episode | undefined {
  return project.episodes.find((episode) => episode.id === project.active_episode_id) ?? project.episodes[0];
}

export function previewRename(
  project: Project,
  rule: Partial<RenameRule>,
  scope: RenameScope,
  selectedIds: readonly string[] = [],
): RenamePreviewRow[] {
  const episode = activeEpisode(project);
  if (!episode) return [];
  const next = normalizeRule(rule);
  const selected = new Set(selectedIds);
  const rows: RenamePreviewRow[] = [];
  let sequence = next.start;
  for (const scene of episode.scenes) {
    let sceneSequence = next.start;
    for (const shot of scene.shots) {
      const inScope = scope === "episode" || selected.has(shot.id);
      const index = next.pattern === "scene-shot" ? sceneSequence : sequence;
      const code = formatShotCode(next, episode.number, scene.number, index);
      const after = next.keepTitle && shot.title.trim() ? `${code} ${shot.title.trim()}` : code;
      rows.push({
        shotId: shot.id,
        scene: scene.number,
        shot: shot.number,
        before: shot.title,
        after: inScope ? after : shot.title,
        selected: inScope,
      });
      if (inScope) {
        sequence++;
        sceneSequence++;
      }
    }
  }
  return rows;
}

export function renameChanges(rows: RenamePreviewRow[]) {
  return rows
    .filter((row) => row.selected && row.after !== row.before)
    .map((row) => ({ id: row.shotId, title: row.after }));
}

export function applyRename(episode: Episode, changes: { id: string; title: string }[]) {
  const titles = new Map(changes.map((change) => [change.id, change.title]));
  let count = 0;
  for (const scene of episode.scenes)
    for (const shot of scene.shots) {
      const title = titles.get(shot.id);
      if (title === undefined || shot.title === title) continue;
      shot.title = title;
      count++;
    }
  return count;
}

export function findShot(project: Project, shotId: string): Shot | null {
  for (const episode of project.episodes)
    for (const scene of episode.scenes) {
      const shot = scene.shots.find((item) => item.id === shotId);
      if (shot) return shot;
    }
  return null;
}
