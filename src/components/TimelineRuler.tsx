import { createPortal } from "react-dom";
import { hasBlockingModal } from "./Modal";
import { PositionStill } from "./PositionStill";
import { Flag } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { usePreviewVideoRef } from "../lib/browserMediaVideo";
import { getPreviewUrl } from "../lib/preview";
import type { ReviewItem } from "../lib/director";
import { frameUs, nearestFrame, formatTimecode } from "../lib/time";
import { rulerPoint, shotAt, timelineTicks, type trackWindow } from "../lib/timeline";
import { episodeLength, markedBounds } from "../lib/transport";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import type { ReviewControls } from "./DirectorReview";
import type { TimelineDrag, TimelineGesture } from "./useTimelineDrag";
import { LEAD, type TimelineView } from "./useTimelineView";

interface RulerProps {
  shots: AssembledShot[];
  view: TimelineView;
  gesture: TimelineGesture;
  review: ReviewControls;
  pending: ReviewItem[];
  span: ReturnType<typeof trackWindow>;
}

function RulerSlider({ shots, view, gesture }: Pick<RulerProps, "shots" | "view" | "gesture">) {
  const [hover, setHover] = useState<{
    time: number;
    left: number;
    center: number;
    top: number;
  } | null>(null);
  const [inspect, show] = useState(false);
  const blocked = useWorkbenchStore((s) => s.isPlaying || !!s.busyLabel);
  const now = useWorkbenchStore((s) => s.playheadUs);
  const marks = useWorkbenchStore((s) => s.marks);
  const fps = useWorkbenchStore((s) => s.project.settings.fps);
  const total = episodeLength(shots);
  const frame = frameUs(fps);

  const over = !!hover;
  // Crossing the ruler en route to a clip should not open a player. While
  // hovering, moves follow the frame immediately without restarting the delay.
  useLayoutEffect(() => {
    if (!over || blocked) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const start = window.setTimeout(() => {
      if (
        !motion.matches &&
        !document.hidden &&
        !hasBlockingModal() &&
        !document.querySelector('[role="menu"]')
      )
        show(true);
    }, 225);
    const viewport = view.scroll.current;
    const leave = () => setHover(null);
    window.addEventListener("keydown", leave, true);
    window.addEventListener("pointerdown", leave, true);
    window.addEventListener("blur", leave);
    document.addEventListener("visibilitychange", leave);
    viewport?.addEventListener("scroll", leave);
    motion.addEventListener("change", leave);
    return () => {
      show(false);
      clearTimeout(start);
      window.removeEventListener("keydown", leave, true);
      window.removeEventListener("pointerdown", leave, true);
      window.removeEventListener("blur", leave);
      document.removeEventListener("visibilitychange", leave);
      viewport?.removeEventListener("scroll", leave);
      motion.removeEventListener("change", leave);
    };
  }, [over, blocked, view.scroll]);
  useLayoutEffect(() => setHover(null), [shots, view.width, view.zoom, blocked]);

  const position = hover && shots[shotAt(shots, hover.time)];
  const showPicture = inspect && !blocked && position && hover && hover.top >= 172;

  function navigate(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;
    const state = useWorkbenchStore.getState();
    if (state.busyLabel) return;
    let time = now;
    switch (e.key) {
      case "Home":
        time = 0;
        break;
      case "End":
        time = total;
        break;
      case "ArrowLeft":
      case "ArrowDown":
      case "ArrowRight":
      case "ArrowUp":
      case "PageUp":
      case "PageDown": {
        const step = e.key.startsWith("Page") ? Math.round(1e6 / frame) : e.shiftKey ? 10 : 1;
        const sign = ["ArrowLeft", "ArrowDown", "PageDown"].includes(e.key) ? -1 : 1;
        time = Math.max(
          0,
          Math.min(total, Math.round((nearestFrame(now, frame) + sign * step) * frame)),
        );
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    state.setIsPlaying(false);
    const shot = shots[shotAt(shots, time)];
    if (shot) state.selectShot(shot.shot_id, false);
    state.setPlayheadUs(time);
  }
  return (
    <div
      className="vtl-ruler-hit"
      role="slider"
      aria-label="时间标尺"
      tabIndex={total ? 0 : -1}
      aria-valuemin={0}
      aria-valuemax={total / 1e6}
      aria-valuenow={now / 1e6}
      aria-valuetext={formatTimecode(now)}
      aria-disabled={!total}
      aria-description="悬停预览，拖动定位，按住 Shift 拖选区间，按住 Option 或 Alt 暂停吸附"
      onKeyDown={navigate}
      onPointerDown={(e) => {
        setHover(null);
        gesture.begin(e, e.shiftKey ? { kind: "range", edge: "both" } : { kind: "scrub" });
      }}
      onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => {
        if (!total || e.buttons || gesture.drag || e.pointerType === "touch") return;
        const viewport = view.scroll.current!;
        const rect = viewport.getBoundingClientRect();
        const local = e.clientX - rect.left;
        const raw = ((viewport.scrollLeft + local - LEAD) * 1e6) / view.zoom;
        const points = [marks.startUs, marks.endUs].filter((t): t is number => t != null);
        const { time } = rulerPoint(
          shots,
          raw,
          total,
          frame,
          view.zoom,
          view.snapping && !e.altKey,
          points,
        );
        const left = viewport.scrollLeft + Math.min(Math.max(local + 10, 0), viewport.clientWidth - 92);
        const center = rect.left + LEAD + view.px(time) - viewport.scrollLeft;
        setHover({ time, left, center, top: rect.top });
      }}
    >
      {hover && !gesture.drag && (
        <>
          <span className="vtl-skimmer" style={{ left: view.px(hover.time) + LEAD }} />
          {showPicture ? (
            createPortal(
              <div
                className="vtl-peek"
                aria-hidden
                style={{
                  left: Math.max(8, Math.min(innerWidth - 208, hover.center - 100)),
                  bottom: innerHeight - hover.top + 7,
                }}
              >
                <div className="position-preview">
                  <PositionStill shot={position} position={hover.time} fps={fps} />
                </div>
                <div className="vtl-peek-label">
                  <span>{position.title.trim() || "未命名镜头"}</span>
                  <time>{formatTimecode(hover.time)}</time>
                </div>
              </div>,
              document.body,
            )
          ) : (
            <span className="vtl-hover-time" style={{ left: hover.left }}>
              {formatTimecode(hover.time)}
            </span>
          )}
        </>
      )}
    </div>
  );
}

export function TimelineRuler({ shots, view, gesture, review, pending, span }: RulerProps) {
  const fps = useWorkbenchStore((s) => s.project.settings.fps);
  const marks = useWorkbenchStore((s) => s.marks);
  const range = gesture.drag?.kind === "range" ? gesture.drag.marks : marks;
  const total = episodeLength(shots);
  const bounds = markedBounds(range, total);
  const { zoom, px } = view;
  const { start, end } = span;
  const ticks = useMemo(() => {
    const lines: string[] = [];
    const labels: { left: number; label: string }[] = [];
    for (const tick of timelineTicks(total, zoom, start, end - start, fps)) {
      const x = Math.round(tick.t * zoom);
      lines.push("M" + (x - start + 0.5) + " 12v-" + (tick.label ? 10 : tick.middle ? 6 : 3));
      if (tick.label && x + LEAD + 10 + tick.label.length * 7 < view.contentWidth)
        labels.push({ left: x + LEAD, label: tick.label });
    }
    return { path: lines.join(""), labels };
  }, [total, zoom, start, end, fps, view.contentWidth]);

  const pins = useMemo(() => {
    const clusters: { x: number; items: ReviewItem[] }[] = [];
    for (const item of pending) {
      const x = px(item.time);
      if (x < start || x > end) continue;
      const last = clusters[clusters.length - 1];
      if (last && x - last.x < 18) last.items.push(item);
      else clusters.push({ x, items: [item] });
    }
    return clusters;
  }, [pending, px, start, end]);

  return (
    <div className="vtl-ruler">
      {bounds && (
        <div
          aria-label="标记区间"
          className="vtl-range"
          style={{
            left: LEAD + px(bounds.startUs),
            width: Math.max(2, px(bounds.endUs - bounds.startUs)),
          }}
        />
      )}
      <svg
        aria-hidden
        className="vtl-ticks"
        height="12"
        width={end - start}
        style={{ left: start + LEAD }}
      >
        <path d={ticks.path} fill="none" stroke="currentColor" />
      </svg>
      {ticks.labels.map(({ label, left }) => (
        <span key={left} className="vtl-time" aria-hidden style={{ left }}>
          {label}
        </span>
      ))}
      <RulerSlider shots={shots} view={view} gesture={gesture} />
      {pins.map(({ x, items }) => {
        const next =
          items[(items.findIndex((item) => item.mark.id === review.focused) + 1) % items.length];
        const extra = items.length === 1 ? "" : " · 共 " + items.length + " 条，点击切换";
        return (
          <button
            key={items[0].mark.id}
            className="vtl-flag"
            data-status={next.reason ? "changed" : next.mark.redo ? "redo" : "pending"}
            title={next.mark.category + " · " + next.mark.text + extra}
            aria-label={"定位批注 " + next.mark.text + extra}
            style={{ left: LEAD + x }}
            onClick={() => review.jump(next, true)}
          >
            <Flag size={14} fill="currentColor" />
          </button>
        );
      })}
      {(["in", "out"] as const).map((edge) => {
        const time = edge === "in" ? range.startUs : range.endUs;
        if (time == null || time > total) return null;
        const frame = frameUs(fps);
        const seek =
          edge === "in" ? time : Math.max(0, Math.round((nearestFrame(time, frame) - 1) * frame));
        const name = edge === "in" ? "入点" : "出点";
        return (
          <button
            key={edge}
            className="vtl-mark"
            data-edge={edge}
            aria-label={"定位" + name}
            title={"拖动调整" + name + " · " + formatTimecode(time)}
            style={{ left: LEAD + px(time) }}
            onClick={() => {
              const state = useWorkbenchStore.getState();
              state.setIsPlaying(false);
              state.setPlayheadUs(seek);
              const shot = shots[shotAt(shots, seek)];
              if (shot) state.selectShot(shot.shot_id, false);
            }}
            onPointerDown={(e) => gesture.begin(e, { kind: "range", edge })}
          />
        );
      })}
    </div>
  );
}

// Playback moves one thin element. Manual panning and pointer-centred zoom
// should never snap back to a paused playhead.
export function TimelinePlayhead({ view }: { view: TimelineView }) {
  const time = useWorkbenchStore((s) => s.playheadUs);
  const previous = useRef(time);
  const x = LEAD + view.px(time);
  useLayoutEffect(() => {
    const el = view.scroll.current;
    if (!el || time === previous.current) return;
    previous.current = time;
    if (el.hasAttribute("data-gesture")) return;
    if (x < el.scrollLeft + 6 || x > el.scrollLeft + el.clientWidth - 6) {
      const { isPlaying, playbackRate } = useWorkbenchStore.getState();
      const fraction = !isPlaying ? 0.5 : playbackRate > 0 ? 0.12 : 0.88;
      el.scrollLeft = x - el.clientWidth * fraction;
    }
  }, [time, x, view.scroll]);
  return (
    <div
      aria-hidden
      className="vtl-playhead"
      style={{ transform: "translateX(" + Math.round(x) + "px)" }}
    />
  );
}

function EdgeFrame({ drag }: { drag: Extract<TimelineDrag, { kind: "trim" }> }) {
  const [ready, setReady] = useState(false);
  const asset = drag.shot.picture_asset;
  const src = getPreviewUrl(asset);
  const video = usePreviewVideoRef(src);
  const frame = frameUs(useWorkbenchStore((s) => s.project.settings.fps));
  const time = Math.max(0, drag.change.value - (drag.edge === "trim_out_us" ? Math.round(frame) : 0));
  useLayoutEffect(() => {
    const el = video.current;
    if (!el) return;
    const update = () => {
      el.currentTime = time / 1e6;
    };
    if (el.readyState >= 1) update();
    else el.addEventListener("loadedmetadata", update, { once: true });
    return () => el.removeEventListener("loadedmetadata", update);
  }, [time, src]);
  return src && asset?.kind === "video" ? (
    <video
      ref={video}
      className="vtl-edge-frame"
      muted
      playsInline
      preload={src.startsWith("blob:") ? "metadata" : undefined}
      src={src}
      aria-hidden
      hidden={!ready}
      onSeeked={() => setReady(true)}
      onLoadedData={() => setReady(true)}
      onError={() => setReady(false)}
    />
  ) : null;
}

export function TimelineFeedback({
  view,
  drag,
  total,
}: {
  view: TimelineView;
  drag: TimelineDrag;
  total: number;
}) {
  // The dock scrolls internally. Keep the HUD in viewport coordinates so
  // its source preview can extend above the visible timeline.
  const el = view.scroll.current;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const x = LEAD + view.px(drag.time) - el.scrollLeft;
  const left = rect.left + Math.min(Math.max(0, x - 112), Math.max(0, view.width - 224));
  const bottom = rect.top > 84 ? innerHeight - rect.top + 4 : 4;
  const snap = drag.kind !== "move" && drag.snap;
  return (
    <div className="vtl-feedback" role="status" style={{ left, bottom }}>
      {drag.kind === "trim" && rect.top >= 180 && <EdgeFrame drag={drag} />}
      {drag.kind === "music" && <div>{drag.clip.label}</div>}
      <div>
        {drag.kind === "trim" ? (
          <>
            <strong>
              {drag.edge === "trim_in_us" ? "入点 " : "出点 "}
              {formatTimecode(drag.change.value)}
            </strong>
            <span>
              {drag.change.frames > 0 ? "+" : ""}
              {drag.change.frames} 帧
            </span>
          </>
        ) : drag.kind === "move" ? (
          <strong>移动 {drag.moving.size} 镜</strong>
        ) : drag.kind === "music" ? (
          <strong>起点 {formatTimecode(drag.time)}</strong>
        ) : (
          <strong>{formatTimecode(drag.time)}</strong>
        )}
        {snap && <span className="vtl-snapped">吸附{snap}</span>}
      </div>
      {drag.kind === "trim" && (
        <div>
          时长 {formatTimecode(drag.change.duration)} {drag.change.limit}
        </div>
      )}
      {drag.kind === "move" && (
        <div>
          {drag.drop
            ? "放在「" + drag.drop.target.title + "」" + (drag.drop.side === "before" ? "前" : "后")
            : "松开取消移动"}
        </div>
      )}
      {drag.kind === "range" && (
        <div>区间 {formatTimecode((drag.marks.endUs ?? total) - (drag.marks.startUs ?? 0))}</div>
      )}
    </div>
  );
}
