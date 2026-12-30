import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import {
  defaultLayout,
  preferenceKey,
  studioKey,
  readStudioMode,
  type StudioMode,
  readLayout,
  resolveLayout,
  resizePanel,
  type Panel,
  type Preferences,
} from "../lib/layout";

function read(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function initialLayouts() {
  const settings = (mode: StudioMode) => readLayout(read(preferenceKey(mode)), mode);
  return { cut: settings("cut"), select: settings("select"), review: settings("review") };
}

function measure() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export type WorkspaceLayout = ReturnType<typeof useWorkspaceLayout>;

export function useWorkspaceLayout() {
  const [mode, setMode] = useState<StudioMode>(() => readStudioMode(read(studioKey)));
  const [layouts, setLayouts] = useState(initialLayouts);
  const preferences = layouts[mode];
  // Resizing and toggling panels apply only to the active task. Keep the
  // other layouts intact, including when storage is unavailable.
  const save = useCallback(
    (update: (previous: Preferences) => Preferences) => {
      setLayouts((all) => {
        const next = update(all[mode]);
        return next === all[mode] ? all : { ...all, [mode]: next };
      });
    },
    [mode],
  );
  const [viewport, setViewport] = useState(measure);
  const [overlay, open] = useState<Panel | null>(null);
  const [drag, preview] = useState<{ panel: Panel; size: number } | null>(null);
  const current = drag ? resizePanel(preferences, viewport, drag.panel, drag.size) : preferences;
  const geometry = resolveLayout(current, viewport, overlay);
  const drawer = overlay && geometry[overlay].mode === "overlay" ? overlay : null;
  useLayoutEffect(() => {
    function resize() {
      preview(null);
      setViewport(measure());
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useLayoutEffect(() => {
    if (overlay && !drawer) open(null);
  }, [overlay, drawer]);
  useEffect(() => {
    try {
      localStorage.setItem(preferenceKey(mode), JSON.stringify(preferences));
      localStorage.setItem(studioKey, mode);
    } catch {
      /* Storage can be unavailable in private or file-based sessions. */
    }
  }, [preferences, mode]);

  const resize = useCallback(
    (panel: Panel, size?: number) => {
      preview(null);
      save((old) => resizePanel(old, viewport, panel, size));
    },
    [viewport, save],
  );
  const reveal = useCallback(
    (panel: Panel, visible = true) => {
      if (resolveLayout(preferences, viewport)[panel].mode === "overlay") open(visible ? panel : null);
      else {
        open(null);
        save((old) => {
          if (!!old[panel].hidden === !visible) return old;
          return { ...old, [panel]: { ...old[panel], hidden: !visible } };
        });
      }
    },
    [preferences, viewport, save],
  );
  const toggle = (panel: Panel) => reveal(panel, !geometry[panel].visible);
  const reset = useCallback(() => {
    open(null);
    preview(null);
    save(() => defaultLayout(mode));
  }, [mode, save]);
  const changeMode = useCallback((value: StudioMode) => {
    window.dispatchEvent(new Event("vedia:leave-cinema"));
    open(null);
    preview(null);
    setMode(value);
  }, []);
  const dismiss = useCallback(() => open(null), []);
  const style = useMemo(
    () =>
      ({
        "--sidebar-width": geometry.sidebar.size + "px",
        "--inspector-width": geometry.inspector.size + "px",
        "--timeline-height": geometry.timeline.size + "px",
      }) as CSSProperties,
    [geometry.sidebar.size, geometry.inspector.size, geometry.timeline.size],
  );
  return {
    mode,
    changeMode,
    geometry,
    drawer,
    style,
    resize,
    reveal,
    toggle,
    preview,
    reset,
    dismiss,
    dragging: drag?.panel,
  };
}
