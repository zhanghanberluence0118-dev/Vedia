import { useRef, type KeyboardEvent } from "react";
import { sourceGrid, trimFrameLimits } from "../lib/source";
import { formatTimecode } from "../lib/time";

export type MarkedRange = { start: number; end: number };
type Side = keyof MarkedRange;
type Drag = { pointer: number; origin: MarkedRange; time: number; x: number; width: number };
type Props = {
  grid: ReturnType<typeof sourceGrid>;
  time: number;
  selection: MarkedRange;
  seek: (us: number) => void;
  update: (range: MarkedRange, time: number) => void;
};

export function SourceRange({ grid, time, selection, seek, update }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>();
  const duration = grid.at(grid.count);
  const limits = trimFrameLimits(grid, selection.start, selection.end);
  const pct = (us: number) => (100 * us) / Math.max(1, duration) + "%";
  function cancel() {
    const original = drag.current;
    drag.current = undefined;
    if (original) update(original.origin, original.time);
  }
  function handle(side: Side) {
    const head = side === "start";
    const label = head ? "调整入点" : "调整出点";
    const min = head ? 0 : limits.firstEnd;
    const max = head ? limits.lastStart : grid.count;
    const value = selection[side];
    const index = value === duration ? grid.count : grid.frameAt(value);
    const change = (frame: number) => {
      const next = Math.max(min, Math.min(max, frame));
      const point = grid.at(next);
      update({ ...selection, [side]: point }, head ? point : grid.endFrame(point));
    };
    function key(e: KeyboardEvent<HTMLDivElement>) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
      if (e.key === "Escape" && drag.current) cancel();
      else {
        const step = e.shiftKey ? 10 : 1;
        const keys: Record<string, number> = {
          ArrowLeft: index - step,
          ArrowDown: index - step,
          ArrowRight: index + step,
          ArrowUp: index + step,
          PageUp: index + 10,
          PageDown: index - 10,
          Home: min,
          End: max,
        };
        if (!Object.prototype.hasOwnProperty.call(keys, e.key)) return;
        change(keys[e.key]);
      }
      e.preventDefault();
      e.stopPropagation();
    }
    return (
      <div
        className="source-grip"
        data-side={side}
        style={{ left: pct(value) }}
        role="slider"
        tabIndex={0}
        title={label + " · 方向键逐帧，按住 Shift 跨 10 帧"}
        aria-label={label}
        aria-valuetext={formatTimecode(value)}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.max(min, Math.min(max, index))}
        onKeyDown={key}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary || drag.current || !track.current) return;
          e.preventDefault();
          drag.current = {
            pointer: e.pointerId,
            origin: selection,
            time,
            x: e.clientX,
            width: track.current.clientWidth,
          };
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          seek(head ? value : grid.endFrame(value));
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || d.pointer !== e.pointerId || !d.width) return;
          const us = d.origin[side] + ((e.clientX - d.x) * duration) / d.width;
          change(us >= duration ? grid.count : grid.frameAt(us));
        }}
        onPointerUp={(e) => {
          if (drag.current?.pointer === e.pointerId) drag.current = undefined;
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      />
    );
  }
  return (
    <div className="source-range" ref={track}>
      <div
        className="source-cut"
        style={{ left: pct(selection.start), width: pct(selection.end - selection.start) }}
      />
      <div className="source-needle" style={{ left: pct(time) }} />
      <input
        type="range"
        aria-label="源片帧"
        aria-valuetext={formatTimecode(time)}
        min={0}
        max={grid.count - 1}
        step={1}
        value={grid.frameAt(time)}
        onChange={(e) => seek(grid.at(+e.target.value))}
      />
      {handle("start")}
      {handle("end")}
    </div>
  );
}
