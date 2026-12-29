import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { frameUs, nearestFrame } from "../lib/time";
import { dropPosition, rulerPoint, shotAt, trimEdge, type TrimEdge } from "../lib/timeline";
import { episodeLength, markFrame, type Marks } from "../lib/transport";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot, BgmClip } from "../types/vedia";
import { LEAD, type TimelineView } from "./useTimelineView";

type Request =
  | { kind: "scrub" }
  | { kind: "range"; edge: "in" | "out" | "both" }
  | { kind: "move"; shot: AssembledShot }
  | { kind: "music"; clip: BgmClip }
  | { kind: "trim"; shot: AssembledShot; edge: TrimEdge };

type EdgeChange = NonNullable<ReturnType<typeof trimEdge>>;
export type TimelineDrag =
  | { kind: "scrub"; time: number; snap: string }
  | { kind: "range"; time: number; snap: string; marks: Marks }
  | { kind: "music"; clip: BgmClip; time: number; snap: string }
  | { kind: "move"; moving: Set<string>; drop: ReturnType<typeof dropPosition>; time: number }
  | {
      kind: "trim";
      shot: AssembledShot;
      edge: TrimEdge;
      change: EdgeChange;
      time: number;
      snap: string;
    };

function commitTrim(shot: AssembledShot, edge: TrimEdge, change: EdgeChange, frame: number) {
  const state = useWorkbenchStore.getState();
  if (state.busyLabel || !shot.picture_take) return;
  if (change.offset)
    state.updateTake(shot.shot_id, "picture", shot.picture_take.id, { [edge]: change.value });
  state.selectShot(shot.shot_id, false);
  state.setPlayheadUs(
    shot.timeline_start_us +
      (edge === "trim_in_us" ? 0 : Math.max(0, change.duration - Math.round(frame))),
  );
}

function beforeEnd(end: number, frame: number) {
  return Math.max(0, Math.round((nearestFrame(end, frame) - 1) * frame));
}

export function useTimelineDrag(view: TimelineView, shots: AssembledShot[]) {
  const project = useWorkbenchStore((s) => s.project);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const [drag, setDrag] = useState<TimelineDrag | null>(null);
  const cancel = useRef<() => void>();
  const consumed = useRef(false);
  const { zoom, px } = view;
  const fps = project.settings.fps;
  const frame = frameUs(fps);
  const total = episodeLength(shots);
  useLayoutEffect(() => () => cancel.current?.(), [project, zoom, busy]);

  function nudge(shot: AssembledShot, edge: TrimEdge, frames: number) {
    if (busy) return;
    const change = trimEdge(shot, edge, frames, frame);
    if (!change) return;
    const state = useWorkbenchStore.getState();
    state.setIsPlaying(false);
    if (change.offset) commitTrim(shot, edge, change, frame);
    else if (change.limit) state.showToast("info", change.limit);
  }

  function begin(e: ReactPointerEvent, request: Request) {
    const el = view.scroll.current;
    if (!el || busy || cancel.current || !total || !e.isPrimary || e.button !== 0) return;
    const viewport = el;
    // Keep native horizontal touch scrolling and modified selection clicks.
    const tap = request.kind === "move" || request.kind === "music";
    if (tap && (e.pointerType === "touch" || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
    const initial = useWorkbenchStore.getState();
    const moving = new Set(
      request.kind !== "move"
        ? []
        : initial.selectedShotIds.includes(request.shot.shot_id)
          ? initial.selectedShotIds
          : [request.shot.shot_id],
    );
    const { pointerId, clientX: x0, clientY: y0 } = e;
    const startScroll = viewport.scrollLeft;
    const startX = startScroll + x0 - viewport.getBoundingClientRect().left - LEAD;
    const marks = [initial.marks.startUs, initial.marks.endUs].filter((v): v is number => v != null);
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    let x = x0,
      y = y0,
      alt = e.altKey;
    let active = false,
      moved = false,
      raf = 0,
      last = performance.now();

    // Capture on the persistent viewport, never on a clip which might be
    // unmounted during autoscroll. A click remains a click until the threshold.
    function activate() {
      active = true;
      consumed.current = true;
      viewport.dataset.gesture = request.kind;
      viewport.focus({ preventScroll: true });
      viewport.setPointerCapture(pointerId);
      initial.setIsPlaying(false);
    }

    function sample(rect: DOMRect): TimelineDrag | null {
      const pos = viewport.scrollLeft + x - rect.left - LEAD;
      const raw = (pos * 1e6) / zoom;
      const snap = view.snapping && !alt;
      if (request.kind === "move") {
        const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
        return {
          kind: "move",
          moving,
          time: raw,
          drop: inside ? dropPosition(shots, raw, moving) : null,
        };
      }
      if (request.kind === "music") {
        const at = request.clip.timeline_start_us + ((pos - startX) * 1e6) / zoom;
        const point = rulerPoint(shots, at, total, frame, zoom, snap, [initial.playheadUs, ...marks]);
        const time = Math.min(beforeEnd(total, frame), point.time);
        return {
          ...request,
          time,
          snap:
            time !== point.time
              ? ""
              : point.snap === "标记" && time === initial.playheadUs
                ? "播放头"
                : point.snap,
        };
      }
      if (request.kind === "trim") {
        const { shot, edge } = request;
        const base = shot.timeline_start_us + (edge === "trim_in_us" ? 0 : shot.duration_us);
        let delta = ((pos - startX) * 1e6) / zoom;
        let guide = "";
        if (moved && snap) {
          let distance = 5;
          for (const t of [initial.playheadUs, ...marks]) {
            const diff = Math.abs(px(t - base) - (pos - startX));
            if (t === base || diff > distance) continue;
            distance = diff;
            guide = t === initial.playheadUs ? "播放头" : "标记";
            delta = t - base;
          }
        }
        const change = trimEdge(shot, edge, Math.round(delta / frame), frame);
        if (!change) return null;
        return { ...request, change, time: base + change.offset, snap: change.limit ? "" : guide };
      }
      const marker =
        request.kind === "range" && request.edge !== "both"
          ? request.edge === "in"
            ? initial.marks.startUs
            : initial.marks.endUs
          : undefined;
      const point = rulerPoint(
        shots,
        marker == null ? raw : marker + ((pos - startX) * 1e6) / zoom,
        total,
        frame,
        zoom,
        snap && (marker == null || moved),
        request.kind === "scrub" ? marks : [],
      );
      if (request.kind === "scrub") return { kind: "scrub", ...point };
      if (request.edge === "both") {
        const start = rulerPoint(shots, (startX * 1e6) / zoom, total, frame, zoom, snap).time;
        const head = markFrame({}, "in", Math.min(start, point.time), total, fps);
        return {
          kind: "range",
          ...point,
          marks: markFrame(head, "out", Math.max(start, point.time), total, fps),
        };
      }
      const time =
        request.edge === "in"
          ? Math.min(point.time, beforeEnd(initial.marks.endUs ?? total, frame))
          : Math.max(initial.marks.startUs ?? 0, beforeEnd(point.time, frame));
      return {
        kind: "range",
        time,
        snap: point.snap,
        marks: markFrame(initial.marks, request.edge, time, total, fps),
      };
    }

    function preview(rect: DOMRect) {
      const next = sample(rect);
      if (!next) return abort();
      if (
        (next.kind === "scrub" || next.kind === "range") &&
        next.time !== useWorkbenchStore.getState().playheadUs
      )
        initial.setPlayheadUs(next.time);
      setDrag(next);
    }

    function tick(now: number) {
      raf = 0;
      const rect = viewport.getBoundingClientRect();
      const elapsed = Math.min(32, Math.max(0, now - last));
      last = now;
      if (moved && y >= rect.top - 64 && y <= rect.bottom + 64) {
        const edge = 36;
        const pressure = Math.min(0, x - rect.left - edge) + Math.max(0, x - rect.right + edge);
        if (pressure) {
          const before = viewport.scrollLeft;
          viewport.scrollLeft += Math.sign(pressure) * Math.min(1, (pressure / edge) ** 2) * elapsed;
          if (before !== viewport.scrollLeft) queue();
        }
      }
      preview(rect);
    }

    function queue() {
      if (active && !raf) raf = requestAnimationFrame(tick);
    }
    function move(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      if (!event.buttons) return abort();
      x = event.clientX;
      y = event.clientY;
      alt = event.altKey;
      moved ||= tap ? Math.abs(x - x0) >= 5 : Math.hypot(x - x0, y - y0) >= 2;
      if (moved && !active) activate();
      if (active) event.preventDefault();
      queue();
    }

    function dispose() {
      controller.abort();
      cancelAnimationFrame(raf);
      cancel.current = undefined;
      if (!active) return;
      if (viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
      delete viewport.dataset.gesture;
      setDrag(null);
    }

    function abort() {
      dispose();
      if (!active || useWorkbenchStore.getState().project !== project) return;
      viewport.scrollLeft = startScroll;
      if (request.kind === "scrub" || request.kind === "range")
        initial.setPlayheadUs(initial.playheadUs);
    }

    function end(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      if (event.type === "lostpointercapture" && event.target !== viewport) return;
      const state = useWorkbenchStore.getState();
      if (event.type !== "pointerup" || state.project !== project || state.busyLabel) return abort();
      if (!active) return dispose();
      x = event.clientX;
      y = event.clientY;
      alt = event.altKey;
      // Pointerup may arrive before the next animation frame. Use its exact
      // coordinates, then commit the gesture in one operation.
      const final = sample(viewport.getBoundingClientRect());
      dispose();
      if (!final) return;
      if (final.kind === "move") {
        const { drop } = final;
        if (drop) state.moveShots([...moving], drop.target.shot_id, drop.side);
      } else if (final.kind === "trim") {
        commitTrim(final.shot, final.edge, final.change, frame);
      } else if (final.kind === "music") {
        if (final.time !== final.clip.timeline_start_us)
          state.updateBgm(final.clip.id, { timeline_start_us: final.time });
      } else {
        if (final.kind === "range") {
          if (final.marks.startUs != null) {
            state.setPlayheadUs(final.marks.startUs);
            state.setMark("in");
          }
          if (final.marks.endUs != null) {
            state.setPlayheadUs(beforeEnd(final.marks.endUs, frame));
            state.setMark("out");
          }
        }
        const at = shots[shotAt(shots, final.time)];
        if (at) state.selectShot(at.shot_id, false);
        state.setPlayheadUs(final.time);
      }
    }

    function key(event: KeyboardEvent) {
      if (!active) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        abort();
      } else if (event.key === "Alt") {
        alt = event.altKey;
        queue();
      } else if (event.type === "keydown" && event.key !== "Shift") abort();
    }
    cancel.current = abort;
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", end, options);
    window.addEventListener("pointercancel", end, options);
    window.addEventListener("keydown", key, options);
    window.addEventListener("keyup", key, options);
    window.addEventListener("blur", abort, { signal: controller.signal });
    viewport.addEventListener("lostpointercapture", end, options);
    viewport.addEventListener("scroll", queue, options);
    if (!tap) {
      e.preventDefault();
      activate();
      preview(viewport.getBoundingClientRect());
    }
  }

  return {
    drag,
    begin,
    nudge,
    onPointerDownCapture() {
      consumed.current = false;
    },
    onClickCapture(e: MouseEvent) {
      if (e.detail && consumed.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}
export type TimelineGesture = ReturnType<typeof useTimelineDrag>;
