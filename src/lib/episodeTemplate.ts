import { setAspect } from "./formats";
import { uid } from "./time";
import type { ExportCaptions, ProductionPrefs, Project, SubtitlePosition } from "../types/vedia";

export const TEMPLATE_STORE_KEY = "vedia.episodeTemplates.v1";
export const TEMPLATE_LIMIT = 20;

export interface EpisodeTemplate {
  id: string;
  name: string;
  created_at: string;
  settings: {
    aspect: string;
    fps: string;
    width: number;
    height: number;
    audio_sample_rate: number;
  };
  production: ProductionPrefs;
}

export interface TemplateDraft {
  name: string;
  aspect: string;
  fps: string;
  subtitle_position: SubtitlePosition;
  subtitle_max_chars: number;
  subtitle_max_lines: number;
  subtitle_default: boolean;
  export_captions: ExportCaptions;
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

function cleanName(name: string) {
  return name.normalize("NFC").trim().slice(0, 40);
}

function clamp(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

export function defaultProduction(project?: Project): ProductionPrefs {
  return {
    subtitle_position: project?.production?.subtitle_position === "top" ? "top" : "bottom",
    subtitle_max_chars: clamp(project?.production?.subtitle_max_chars, 8, 32, 16),
    subtitle_max_lines: clamp(project?.production?.subtitle_max_lines, 1, 4, 2),
    subtitle_default: project?.production?.subtitle_default !== false,
    export_captions:
      project?.production?.export_captions === "all" || project?.production?.export_captions === "none"
        ? project.production.export_captions
        : "enabled",
  };
}

export function draftFromProject(project: Project, name = ""): TemplateDraft {
  const production = defaultProduction(project);
  return {
    name,
    aspect: project.settings.aspect,
    fps: project.settings.fps,
    subtitle_position: production.subtitle_position ?? "bottom",
    subtitle_max_chars: production.subtitle_max_chars ?? 16,
    subtitle_max_lines: production.subtitle_max_lines ?? 2,
    subtitle_default: production.subtitle_default !== false,
    export_captions: production.export_captions ?? "enabled",
  };
}

export function templateFromDraft(project: Project, draft: TemplateDraft): EpisodeTemplate {
  const name = cleanName(draft.name);
  if (!name) throw Error("请填写模板名称。");
  return {
    id: uid(),
    name,
    created_at: new Date().toISOString(),
    settings: {
      aspect: draft.aspect || project.settings.aspect,
      fps: draft.fps || project.settings.fps,
      width: project.settings.width,
      height: project.settings.height,
      audio_sample_rate: project.settings.audio_sample_rate,
    },
    production: {
      subtitle_position: draft.subtitle_position === "top" ? "top" : "bottom",
      subtitle_max_chars: clamp(draft.subtitle_max_chars, 8, 32, 16),
      subtitle_max_lines: clamp(draft.subtitle_max_lines, 1, 4, 2),
      subtitle_default: draft.subtitle_default !== false,
      export_captions:
        draft.export_captions === "all" || draft.export_captions === "none"
          ? draft.export_captions
          : "enabled",
    },
  };
}

export function readTemplates(store: Storage | null = storage()): EpisodeTemplate[] {
  if (!store) return [];
  try {
    const raw = store.getItem(TEMPLATE_STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isTemplate).slice(0, TEMPLATE_LIMIT);
  } catch {
    return [];
  }
}

function isTemplate(value: unknown): value is EpisodeTemplate {
  if (!value || typeof value !== "object") return false;
  const item = value as EpisodeTemplate;
  return (
    typeof item.id === "string" &&
    !!item.id &&
    typeof item.name === "string" &&
    !!item.name.trim() &&
    typeof item.created_at === "string" &&
    !!item.settings &&
    typeof item.settings.aspect === "string" &&
    typeof item.settings.fps === "string"
  );
}

export function writeTemplates(templates: EpisodeTemplate[], store: Storage | null = storage()) {
  if (!store) return templates.slice(0, TEMPLATE_LIMIT);
  const next = templates.filter(isTemplate).slice(0, TEMPLATE_LIMIT);
  store.setItem(TEMPLATE_STORE_KEY, JSON.stringify(next));
  return next;
}

export function saveTemplate(template: EpisodeTemplate, store: Storage | null = storage()) {
  const current = readTemplates(store).filter((item) => item.id !== template.id && item.name !== template.name);
  return writeTemplates([template, ...current], store);
}

export function removeTemplate(id: string, store: Storage | null = storage()) {
  return writeTemplates(
    readTemplates(store).filter((item) => item.id !== id),
    store,
  );
}

export function clearTemplates(store: Storage | null = storage()) {
  store?.removeItem(TEMPLATE_STORE_KEY);
}

/** Apply reusable production settings. Does not rewrite takes or dialogue. */
export function applyTemplateToProject(project: Project, template: EpisodeTemplate) {
  if (template.settings.aspect) setAspect(project.settings, template.settings.aspect);
  if (template.settings.fps) project.settings.fps = template.settings.fps;
  if (template.settings.audio_sample_rate > 0)
    project.settings.audio_sample_rate = template.settings.audio_sample_rate;
  project.production = defaultProduction({ ...project, production: template.production });
  const episode = project.episodes.find((item) => item.id === project.active_episode_id);
  if (!episode) return;
  const enabled = project.production.subtitle_default !== false;
  for (const scene of episode.scenes)
    for (const shot of scene.shots)
      if (!shot.dialogue_text.trim() && !shot.picture_takes.length && !shot.voice_takes.length)
        shot.subtitle_enabled = enabled;
}
