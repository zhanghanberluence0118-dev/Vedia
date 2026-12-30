import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { useWorkbenchCommands } from "../lib/commands";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { hasBlockingModal } from "./Modal";

export const LEAD = 12;
const TAIL = 24;
const DEFAULT = 72;

export function acceptsTimelineShortcut(e: KeyboardEvent) {
  return !(
    e.defaultPrevented ||
    e.isComposing ||
    e.altKey ||
    useWorkbenchStore.getState().busyLabel ||
    hasBlockingModal() ||
    (e.target instanceof Element &&
      e.target.closest("input,textarea,select,[contenteditable=true],[role=textbox],[role=menu]"))
  );
}

export function useTimelineView(total: number, sample: boolean) {
  const scroll = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState<number | null | undefined>();
  const [width, setWidth] = useState(1100);
  const [bar, setBar] = useState(0);
  const [origin, setOrigin] = useState(0);
  const [snapping, setSnap] = useState(true);
  const anchor = useRef<{ time: number; offset: number } | null>(null);

  // Bound the physical scroller even for multi-hour projects. Native webviews
  // silently clamp large element sizes and would make the tail unreachable.
  const ceiling = total ? Math.min(1200, (16_000_000 * 1e6) / total) : 1200;
  const fit = total ? Math.min(ceiling, (Math.max(1, width - LEAD - TAIL) * 1e6) / total) : DEFAULT;
  const floor = Math.min(24, fit);
  const fitted = manual === null || (manual === undefined && (sample || total > 12e6));
  const zoom = fitted ? fit : Math.min(ceiling, Math.max(floor, manual ?? DEFAULT));
  const px = useCallback((us: number) => (us * zoom) / 1e6, [zoom]);
  const contentWidth = px(total) + LEAD + TAIL;

  useLayoutEffect(() => {
    const el = scroll.current!;
    // Native scrolling remains continuous. React only refreshes the overscan
    // window after travelling a quarter of the viewport.
    const read = () => {
      const step = Math.max(1, Math.floor(el.clientWidth / 4));
      setOrigin(Math.max(0, Math.floor(el.scrollLeft / step)) * step);
    };
    const measure = () => {
      if (!el.clientWidth) return;
      setWidth(el.clientWidth);
      setBar(el.offsetHeight - el.clientHeight);
      read();
    };
    const observe = new ResizeObserver(measure);
    measure();
    observe.observe(el);
    el.addEventListener("scroll", read, { passive: true });
    return () => {
      observe.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, []);

  useLayoutEffect(() => {
    const el = scroll.current!;
    const point = anchor.current;
    anchor.current = null;
    el.scrollLeft = fitted
      ? 0
      : point
        ? LEAD + px(point.time) - point.offset
        : LEAD + px(useWorkbenchStore.getState().playheadUs) - el.clientWidth / 2;
    setOrigin(Math.max(0, el.scrollLeft));
  }, [px, fitted]);

  const setZoom = useCallback(
    (next: number | null, offset?: number, time?: number) => {
      const el = scroll.current;
      if (!el || el.hasAttribute("data-gesture")) return;
      const value = next === null ? null : Math.min(ceiling, Math.max(floor, next));
      anchor.current = null;
      if (offset != null) {
        const at = time ?? ((el.scrollLeft + offset - LEAD) * 1e6) / zoom;
        if (value !== zoom || fitted) anchor.current = { time: at, offset };
        else if (time != null) el.scrollLeft = LEAD + px(time) - offset;
      }
      setManual(value);
    },
    [ceiling, floor, zoom, fitted, px],
  );

  const zoomIn = () => setZoom(zoom * 1.5);
  const zoomOut = () => setZoom(zoom / 1.5);
  const fitAll = () => setZoom(null);
  const zoomTo = (from: number, to: number) => {
    if (from < to) setZoom(((width - LEAD - TAIL) * 0.8e6) / (to - from), width / 2, (from + to) / 2);
  };
  const toggleSnap = () => setSnap((s) => !s);
  useWorkbenchCommands({
    "zoom-in": zoomIn,
    "zoom-out": zoomOut,
    "zoom-fit": fitAll,
    snap: toggleSnap,
  });

  useEffect(() => {
    const el = scroll.current!;
    function wheel(e: WheelEvent) {
      if (
        e.defaultPrevented ||
        !e.deltaY ||
        (e.target instanceof Element && e.target.closest("dialog,select,input,textarea"))
      )
        return;
      const y = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1);
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const offset = e.clientX - el.getBoundingClientRect().left;
        setZoom(zoom * Math.exp(Math.max(-1, Math.min(1, -y * 0.005))), offset);
      } else if (!e.deltaX && el.scrollWidth > el.clientWidth) {
        const stack = e.target instanceof Element && e.target.closest(".vtl-music");
        if (!e.shiftKey && stack && stack.scrollHeight > stack.clientHeight) return;
        e.preventDefault();
        el.scrollLeft += y;
      }
    }
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoom, setZoom]);

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || !acceptsTimelineShortcut(e)) return;
      if (e.code === "KeyS" && !e.repeat && !e.shiftKey) toggleSnap();
      else if (e.code === "Backslash" && !e.shiftKey) fitAll();
      else if (e.code === "Equal" || e.code === "NumpadAdd") zoomIn();
      else if (e.code === "Minus" || e.code === "NumpadSubtract") zoomOut();
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [zoom, setZoom]);

  return {
    scroll,
    width,
    origin,
    bar,
    zoom,
    floor,
    ceiling,
    fitted,
    contentWidth,
    px,
    setZoom,
    zoomIn,
    zoomOut,
    fitAll,
    zoomTo,
    snapping,
    toggleSnap,
  };
}

export type TimelineView = ReturnType<typeof useTimelineView>;
