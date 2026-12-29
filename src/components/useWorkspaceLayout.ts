import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import {
  defaultLayout,
  layoutKey,
  readLayout,
  resolveLayout,
  resizePanel,
  type Panel,
  type Preferences,
} from "../lib/layout";

function read() {
  try {
    return readLayout(window.localStorage.getItem(layoutKey));
  } catch {
    return defaultLayout();
  }
}

function measure() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export type WorkspaceLayout = ReturnType<typeof useWorkspaceLayout>;

export function useWorkspaceLayout() {
  const [preferences, save] = useState(read);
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
      localStorage.setItem(layoutKey, JSON.stringify(preferences));
    } catch {
      /* Storage can be unavailable in private or file-based sessions. */
    }
  }, [preferences]);

  const resize = useCallback(
    (panel: Panel, size?: number) => {
      preview(null);
      save((old) => resizePanel(old, viewport, panel, size));
    },
    [viewport],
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
    [preferences, viewport],
  );
  const toggle = (panel: Panel) => reveal(panel, !geometry[panel].visible);
  const reset = useCallback(() => {
    open(null);
    preview(null);
    save(defaultLayout());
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
