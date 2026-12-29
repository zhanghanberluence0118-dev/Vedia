import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { panelNames, type Panel } from "../lib/layout";
import type { WorkspaceLayout } from "./useWorkspaceLayout";

export function SplitHandle({ panel, layout }: { panel: Panel; layout: WorkspaceLayout }) {
  const { geometry, preview, resize } = layout;
  const { visible, min, max, size, mode } = geometry[panel];
  const horizontal = panel === "timeline";
  const sign = panel === "sidebar" ? 1 : -1;
  const active = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => active.current?.();
  }, [mode, visible]);

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || active.current || mode !== "docked") return;
    const el: HTMLDivElement = e.currentTarget;
    const id = e.pointerId;
    const start = horizontal ? e.clientY : e.clientX;
    let frame = 0;
    let next = size;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    function value(event: globalThis.PointerEvent) {
      const coordinate = horizontal ? event.clientY : event.clientX;
      return Math.max(min, Math.min(max, Math.round(size + sign * (coordinate - start))));
    }
    function finish(commit = false) {
      if (!active.current) return;
      active.current = null;
      cancelAnimationFrame(frame);
      controller.abort();
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
      document.documentElement.removeAttribute("data-resizing");
      if (commit && next !== size) resize(panel, next);
      else preview(null);
    }
    function cancel() {
      finish();
    }
    e.preventDefault();
    el.focus({ preventScroll: true });
    el.setPointerCapture(id);
    active.current = cancel;
    document.documentElement.dataset.resizing = horizontal ? "row" : "column";
    el.addEventListener(
      "pointermove",
      (event) => {
        if (event.pointerId !== id) return;
        next = value(event);
        if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0;
            preview({ panel, size: next });
          });
      },
      options,
    );
    el.addEventListener(
      "pointerup",
      (event) => {
        if (event.pointerId !== id) return;
        next = value(event);
        finish(true);
      },
      options,
    );
    el.addEventListener("pointercancel", cancel, options);
    el.addEventListener("lostpointercapture", cancel, options);
    window.addEventListener("blur", cancel, options);
    window.addEventListener("resize", cancel, options);
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          cancel();
        }
      },
      { ...options, capture: true },
    );
  }

  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || active.current) return;
    const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
    const direction = keys.indexOf(e.key);
    const step = e.altKey ? 1 : e.shiftKey ? 40 : 12;
    if (direction >= 0)
      resize(panel, Math.max(min, Math.min(max, size + sign * (direction ? step : -step))));
    else if (e.key === "Home") resize(panel, min);
    else if (e.key === "End") resize(panel, max);
    else if (e.key === "Enter") resize(panel);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  if (!visible || mode === "overlay") return null;
  return (
    <div className="vd-split-slot" data-divider={panel}>
      <div
        role="separator"
        tabIndex={0}
        aria-controls={"workspace-" + panel}
        aria-orientation={horizontal ? "horizontal" : "vertical"}
        aria-label={panelNames[panel] + (horizontal ? "高度" : "宽度")}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={size}
        aria-valuetext={size + " 像素"}
        title="拖动调整大小，双击还原"
        onPointerDown={begin}
        onKeyDown={key}
        onDoubleClick={() => resize(panel)}
      />
    </div>
  );
}
