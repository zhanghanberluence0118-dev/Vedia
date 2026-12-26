import type { SubtitlePreset, SubtitleStyle } from "../types/vedia";

export const SUBTITLE_PRESETS: { id: SubtitlePreset; label: string }[] = [
  { id: "classic", label: "经典底框" },
  { id: "short_drama", label: "短剧描边" },
  { id: "minimal", label: "简洁白字" },
  { id: "top_caption", label: "顶部标题" },
];

export function subtitlePreset(name: string): SubtitleStyle {
  switch (name) {
    case "short_drama":
      return {
        preset: "short_drama",
        font_size: 48,
        position: "lower_third",
        outline: true,
        outline_width: 3,
        background: false,
        background_opacity: 0,
        color: "#FFFFFF",
      };
    case "minimal":
      return {
        preset: "minimal",
        font_size: 36,
        position: "bottom",
        outline: true,
        outline_width: 1,
        background: false,
        background_opacity: 0,
        color: "#F8FAFC",
      };
    case "top_caption":
      return {
        preset: "top_caption",
        font_size: 40,
        position: "top",
        outline: true,
        outline_width: 2,
        background: true,
        background_opacity: 0.55,
        color: "#FFFFFF",
      };
    default:
      return {
        preset: "classic",
        font_size: 42,
        position: "bottom",
        outline: true,
        outline_width: 2,
        background: true,
        background_opacity: 0.7,
        color: "#FFFFFF",
      };
  }
}

export function normalizeSubtitleStyle(style?: Partial<SubtitleStyle> | null): SubtitleStyle {
  const base = subtitlePreset(style?.preset && style.preset !== "custom" ? style.preset : "classic");
  const next: SubtitleStyle = { ...base, ...style, preset: style?.preset ?? base.preset };
  next.font_size = Math.min(96, Math.max(18, Math.round(next.font_size || 42)));
  if (!["bottom", "lower_third", "center", "top"].includes(next.position)) next.position = "bottom";
  next.outline_width = Math.min(8, Math.max(0, Math.round(next.outline_width ?? 2)));
  next.background_opacity = Math.min(1, Math.max(0, next.background_opacity ?? 0.7));
  if (!/^#[0-9a-fA-F]{6}$/.test(next.color)) next.color = "#FFFFFF";
  return next;
}

export function subtitlePreviewStyle(style: SubtitleStyle, frameHeight: number) {
  const scale = Math.max(0.35, frameHeight / 1080);
  const fontSize = Math.max(11, Math.round(style.font_size * scale));
  const stroke = style.outline ? Math.max(1, Math.round(style.outline_width * scale)) : 0;
  const position =
    style.position === "top"
      ? { top: "8%", bottom: "auto" }
      : style.position === "center"
        ? { top: "50%", bottom: "auto", transform: "translateY(-50%)" }
        : style.position === "lower_third"
          ? { bottom: "18%", top: "auto" }
          : { bottom: "8%", top: "auto" };
  return {
    fontSize,
    color: style.color,
    textShadow: stroke
      ? `-${stroke}px 0 #000, ${stroke}px 0 #000, 0 -${stroke}px #000, 0 ${stroke}px #000`
      : undefined,
    background: style.background ? `rgba(0,0,0,${style.background_opacity})` : "transparent",
    position,
  };
}

export interface SrtCue {
  start_us: number;
  end_us: number;
  text: string;
}

export function parseSrt(raw: string): SrtCue[] {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const cues: SrtCue[] = [];
  for (const block of text.split(/\n\n+/)) {
    const lines = block
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line.trim());
    if (!lines.length) continue;
    const timingIndex = lines[0].includes("-->") ? 0 : 1;
    const timing = lines[timingIndex];
    if (!timing?.includes("-->")) continue;
    const [start, end] = timing.split("-->");
    const start_us = parseSrtTime(start);
    const end_us = parseSrtTime(end.trim().split(/\s+/)[0] ?? "");
    if (start_us == null || end_us == null || end_us <= start_us) continue;
    const body = lines
      .slice(timingIndex + 1)
      .map((line) => line.replace(/<[^>]+>/g, "").trim())
      .filter(Boolean)
      .join("\n");
    if (body) cues.push({ start_us, end_us, text: body });
  }
  return cues;
}

function parseSrtTime(value: string) {
  const match = value.trim().replace(",", ".").match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  return Math.round((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1e6);
}

export function applySrtToShots<T extends { timeline_start_us: number; duration_us: number; shot_id: string }>(
  shots: T[],
  cues: SrtCue[],
) {
  const assigned = new Map<string, string>();
  for (const shot of shots) {
    const start = shot.timeline_start_us;
    const end = start + shot.duration_us;
    const texts = cues
      .filter((cue) => cue.end_us > start && cue.start_us < end)
      .map((cue) => cue.text);
    if (texts.length) assigned.set(shot.shot_id, texts.join("\n"));
  }
  return assigned;
}
