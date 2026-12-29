/**
 * Panel dimensions are preferences, not properties of a film. In a narrow
 * window temporarily move the supporting panes over the canvas without
 * destroying a user's large-screen arrangement or making the project dirty.
 */
export const panelNames = { sidebar: "分镜列表", inspector: "检查器", timeline: "时间线" } as const;
export type Panel = keyof typeof panelNames;
export const studioModes = ["cut", "select", "review"] as const;
export type StudioMode = (typeof studioModes)[number];
export const studioModeNames: Record<StudioMode, string> = {
  cut: "剪辑",
  select: "选片",
  review: "审片",
};
export const studioKey = "vedia.workspace.mode.v1";
export function readStudioMode(value: string | null): StudioMode {
  return studioModes.find((mode) => mode === value) ?? "cut";
}
export type Side = Exclude<Panel, "timeline">;
export type Preferences = Record<Panel, { size?: number; hidden?: boolean }>;
export type WindowSize = { width: number; height: number };
export type Geometry = {
  mode: "docked" | "overlay";
  visible: boolean;
  size: number;
  min: number;
  max: number;
};

const bounds = {
  sidebar: [200, 400],
  inspector: [256, 480],
  timeline: [216, 440],
} as const;

export function defaultLayout(mode: StudioMode = "cut"): Preferences {
  if (mode === "review")
    return { sidebar: { hidden: true }, inspector: { hidden: true }, timeline: {} };
  if (mode === "select")
    return { sidebar: { hidden: true }, inspector: { size: 292 }, timeline: { hidden: true } };
  return { sidebar: {}, inspector: {}, timeline: {} };
}

export const layoutKey = "vedia.workspace.layout.v1";
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)));

export function preferenceKey(mode: StudioMode) {
  return mode === "cut" ? layoutKey : layoutKey + "." + mode;
}

export function readLayout(data: string | null, mode: StudioMode = "cut") {
  const layout = defaultLayout(mode);
  if (!data) return layout;
  try {
    const parsed = JSON.parse(data);
    for (const panel of Object.keys(panelNames) as Panel[]) {
      const saved = parsed?.[panel];
      if (typeof saved?.hidden === "boolean") layout[panel].hidden = saved.hidden;
      if (Number.isFinite(saved?.size))
        layout[panel].size = clamp(saved.size, bounds[panel][0], bounds[panel][1]);
    }
  } catch {
    // A malformed value from an earlier installation is safe to ignore.
  }
  return layout;
}

export function resolveLayout(
  preferences: Preferences,
  viewport: WindowSize,
  overlay: Panel | null = null,
): Record<Panel, Geometry> {
  const { width, height } = viewport;
  const sidebar = width >= 980;
  const inspector = width >= 720;
  const timeline = height >= 540;
  const left = sidebar && !preferences.sidebar.hidden;
  const right = inspector && !preferences.inspector.hidden;
  const leftSize = preferences.sidebar.size ?? clamp(width * 0.205, 240, 268);
  const rightSize = preferences.inspector.size ?? clamp(width * 0.245, 288, 328);

  // The preview keeps a usable minimum width, even with two oversized saved
  // panes. Share a transient reduction in proportion to their spare space.
  const available = width - clamp(width * 0.375, 380, 500) - (left ? 1 : 0) - (right ? 1 : 0);
  const excess = Math.max(0, (left ? leftSize : 0) + (right ? rightSize : 0) - available);
  const leftShare = left ? leftSize - bounds.sidebar[0] : 0;
  const rightShare = right ? rightSize - bounds.inspector[0] : 0;
  const leftCut = Math.round((excess * leftShare) / Math.max(1, leftShare + rightShare));
  const side = (panel: Side, dock: boolean, size: number, other: number): Geometry => {
    const [min, limit] = bounds[panel];
    const max = Math.max(min, Math.min(limit, available - other));
    return {
      mode: dock ? "docked" : "overlay",
      visible: dock ? !preferences[panel].hidden : overlay === panel,
      min,
      max,
      size: dock
        ? clamp(size, min, max)
        : Math.max(1, Math.min(width - 32, panel === "sidebar" ? 344 : 400)),
    };
  };
  const leftResolved = leftSize - leftCut;
  const rightResolved = rightSize - (excess - leftCut);
  const [min, limit] = bounds.timeline;
  const max = clamp(height - 52 - 1 - clamp(height * 0.48, 256, 356), min, limit);
  return {
    sidebar: side("sidebar", sidebar, leftResolved, right ? rightResolved : 0),
    inspector: side("inspector", inspector, rightResolved, left ? leftResolved : 0),
    timeline: {
      mode: timeline ? "docked" : "overlay",
      visible: timeline ? !preferences.timeline.hidden : overlay === "timeline",
      min,
      max,
      size: timeline
        ? clamp(preferences.timeline.size ?? clamp(height * 0.29, 228, 264), min, max)
        : Math.max(160, Math.min(320, height - 48)),
    },
  };
}

// Once space is constrained, resizing one panel must track its handle 1:1.
// Pin the opposite panel to its visible width for this edit instead of
// repeatedly applying the window's proportional reduction during the drag.
export function resizePanel(prefs: Preferences, viewport: WindowSize, panel: Panel, size?: number) {
  const next = { ...prefs, [panel]: { ...prefs[panel], size } };
  if (size === undefined || panel === "timeline") return next;
  const other = panel === "sidebar" ? "inspector" : "sidebar";
  const layout = resolveLayout(prefs, viewport);
  const target = layout[panel];
  if (!target.visible || target.mode !== "docked") return prefs;
  next[panel].size = clamp(size, target.min, target.max);
  const opposite = layout[other];
  if (
    opposite.visible &&
    opposite.mode === "docked" &&
    resolveLayout(next, viewport)[other].size !== opposite.size
  ) {
    next[other] = { ...prefs[other], size: opposite.size };
  }
  return next;
}
