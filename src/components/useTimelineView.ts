import { useState, useRef, useEffect, useLayoutEffect } from "react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
export function useTimelineView(total: number) {
  const scroll = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState<number | null>(72);
  const [width, setWidth] = useState(1100);
  const [origin, setOrigin] = useState(0);
  const [snapping, setSnap] = useState(true);
  const fit = total ? Math.min(600, (Math.max(1, width - 60) * 1e6) / total) : 72;
  const floor = Math.min(2, fit);
  const zoom = Math.max(floor, manual ?? fit);
  const previous = useRef(zoom);
  useLayoutEffect(() => {
    const el = scroll.current!;
    const read = () => {
      setWidth(el.clientWidth);
      setOrigin(el.scrollLeft);
    };
    const observe = new ResizeObserver(read);
    read();
    observe.observe(el);
    el.addEventListener("scroll", read, { passive: true });
    return () => {
      observe.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, []);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || previous.current === zoom) return;
    previous.current = zoom;
    el.scrollLeft = Math.max(
      0,
      (useWorkbenchStore.getState().playheadUs * zoom) / 1e6 - el.clientWidth / 2,
    );
    setOrigin(el.scrollLeft);
  }, [zoom]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing ||
        e.defaultPrevented ||
        document.querySelector("dialog[open],[role=dialog]") ||
        useWorkbenchStore.getState().busyLabel ||
        (e.target instanceof Element &&
          e.target.closest("input,textarea,select,[contenteditable=true]"))
      )
        return;
      if (e.code === "KeyS" && !e.repeat) setSnap((s) => !s);
      else if (e.code === "Backslash") setManual(null);
      else if (["Minus", "Equal", "NumpadAdd", "NumpadSubtract"].includes(e.code))
        setManual(
          Math.max(
            floor,
            Math.min(600, zoom * (e.code === "Minus" || e.code === "NumpadSubtract" ? 1 / 1.4 : 1.4)),
          ),
        );
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [zoom, floor]);
  return { scroll, zoom, manual, setManual, snapping, setSnap, width, origin, floor };
}
