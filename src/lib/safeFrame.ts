import type { SafeFrameMode } from "../types/vedia";

export interface SafeFrameGuide {
  id: string;
  label: string;
  inset?: { top: number; right: number; bottom: number; left: number };
  band?: { top?: number; right?: number; bottom?: number; left?: number; height?: number; width?: number };
}

export function resolveSafeFrameMode(mode: string | undefined, aspect: string): "9:16" | "16:9" {
  if (mode === "9:16" || mode === "16:9") return mode;
  return aspect === "16:9" ? "16:9" : "9:16";
}

export function safeFrameGuides(mode: "9:16" | "16:9"): SafeFrameGuide[] {
  if (mode === "16:9") {
    return [
      { id: "action", label: "动作安全 90%", inset: { top: 5, right: 5, bottom: 5, left: 5 } },
      { id: "title", label: "标题安全 80%", inset: { top: 10, right: 10, bottom: 10, left: 10 } },
    ];
  }
  return [
    { id: "action", label: "动作安全", inset: { top: 6, right: 6, bottom: 6, left: 6 } },
    { id: "title", label: "标题安全", inset: { top: 10, right: 12, bottom: 18, left: 8 } },
    {
      id: "caption",
      label: "字幕/标题区",
      band: { left: 6, right: 16, bottom: 0, height: 18 },
    },
    {
      id: "social",
      label: "互动按钮",
      band: { right: 0, top: 22, width: 14, height: 52 },
    },
  ];
}
