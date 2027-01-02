import type { Project } from "../types/vedia";

export interface ExportPreset {
  id: string;
  label: string;
  platforms: string;
  desktopEdge: number;
  browserEdge: number;
}

export const EXPORT_PRESETS: ExportPreset[] = [
  { id: "project", label: "工程画幅", platforms: "保持当前工程尺寸", desktopEdge: 0, browserEdge: 0 },
  {
    id: "vertical_1080",
    label: "抖音 / 小红书 / 快手",
    platforms: "竖屏短剧交付",
    desktopEdge: 1080,
    browserEdge: 1920,
  },
  {
    id: "landscape_1080",
    label: "B站 / YouTube",
    platforms: "横屏 1080p",
    desktopEdge: 1080,
    browserEdge: 1920,
  },
  {
    id: "review_720",
    label: "轻量审片",
    platforms: "720p 审片样片",
    desktopEdge: 720,
    browserEdge: 1280,
  },
];

export function presetSize(project: Project, presetId: string, browser: boolean) {
  const preset = EXPORT_PRESETS.find((item) => item.id === presetId) ?? EXPORT_PRESETS[0];
  const edge = browser ? preset.browserEdge : preset.desktopEdge;
  if (!edge) return 0;
  const { width, height } = project.settings;
  const current = browser ? Math.max(width, height) : Math.min(width, height);
  return edge >= current ? 0 : edge;
}
