import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, SlidersHorizontal, LocateFixed, Volume2, VolumeX } from "lucide-react";
import { sourceGrid, trimFrameLimits } from "../lib/source";
import { formatSec, formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { SourceSession } from "./SourceMonitor";

type Range = { start: number; end: number };

function progress(value: number, min: number, max: number) {
  const percent = (100 * (value - min)) / Math.max(max - min, 1);
  return { "--take-fill": Math.max(0, Math.min(100, percent)) + "%" } as CSSProperties;
}

// A pointer drag or held key can produce dozens of input events. Keep its
// interim value local, then issue one atomic trim against the original project.
export function TakeControls({
  session,
  expanded,
  toggle,
  locate,
}: {
  session: SourceSession;
  expanded: boolean;
  toggle: () => void;
  locate: () => void;
}) {
  const { project, shotId, slot, take, asset } = session;
  const { updateTake, setIsPlaying, applySourceTrim } = useWorkbenchStore.getState();
  const grid = sourceGrid(asset.duration_us, project.settings.fps);
  const [draft, display] = useState<Range | null>(null);
  const range = draft ?? { start: take.trim_in_us, end: take.trim_out_us };
  const limits = trimFrameLimits(grid, range.start, range.end);
  const gesture = useRef<{
    next: Range | null;
    cancelled: boolean;
    finish: (selection: Range) => void;
  }>();
  const gain = Math.round(take.volume * 100);

  function commit({ start, end }: Range) {
    applySourceTrim({
      project,
      shotId,
      slot,
      takeId: take.id,
      trim_in_us: start,
      trim_out_us: end,
      choose: false,
    });
  }
  function begin() {
    if (gesture.current) return;
    setIsPlaying(false);
    gesture.current = { next: null, cancelled: false, finish: commit };
  }
  function finish() {
    const active = gesture.current;
    gesture.current = undefined;
    display(null);
    if (active?.next && !active.cancelled) active.finish(active.next);
  }
  function cancel() {
    gesture.current = undefined;
    display(null);
  }
  useEffect(() => {
    // Also end a gesture if the pointer leaves the input or the app loses focus.
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
    };
  }, []);

  function endpoint(side: "start" | "end") {
    const head = side === "start";
    const label = head ? "入点" : "出点";
    const time = range[side];
    const min = head ? 0 : limits.firstEnd;
    const max = head ? limits.lastStart : grid.count;
    const value = time === asset.duration_us ? grid.count : grid.frameAt(time);
    const change = (index: number) => {
      if (gesture.current?.cancelled) return;
      const next = { ...range, [side]: grid.at(Math.min(max, Math.max(min, index))) };
      if (gesture.current) {
        gesture.current.next = next;
        display(next);
      } else commit(next);
    };
    return (
      <label className="take-scale">
        <span>{label}</span>
        <input
          type="range"
          min={min}
          max={max}
          step={1}
          value={value}
          style={progress(value, min, max)}
          disabled={min === max || asset.duration_us < 100_000}
          aria-label={"单段" + label}
          aria-valuetext={formatTimecode(time)}
          onPointerDown={begin}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === "Escape" && gesture.current) {
              e.preventDefault();
              e.stopPropagation();
              gesture.current.cancelled = true;
              display(null);
              return;
            }
            if (
              ![
                "ArrowLeft",
                "ArrowRight",
                "ArrowUp",
                "ArrowDown",
                "PageUp",
                "PageDown",
                "Home",
                "End",
              ].includes(e.key)
            )
              return;
            begin();
            if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
              e.preventDefault();
              change(value + (e.key === "ArrowLeft" ? -10 : 10));
            }
          }}
          onKeyUp={(e) => {
            if (e.key !== "Escape" && e.key !== "Shift") finish();
          }}
          onChange={(e) => change(+e.target.value)}
        />
        <span>{formatTimecode(time)}</span>
      </label>
    );
  }

  return (
    <div className="take-controls">
      <div className="take-controls-heading">
        <button
          className="lib-action"
          aria-label="裁剪与音量"
          aria-expanded={expanded}
          onClick={toggle}
          title={expanded ? "收起裁剪与音量" : "展开裁剪与音量"}
        >
          <SlidersHorizontal size={15} />
          片段调整
          <ChevronDown size={14} />
        </button>
        <button
          className="take-locate"
          aria-label="定位选用版本"
          title={`定位 ${take.label} · ${asset.file_name}`}
          onClick={locate}
        >
          <LocateFixed size={14} />
          <span className="truncate">{take.label}</span>
        </button>
        <span>{formatSec(range.end - range.start)}</span>
      </div>
      {expanded && (
        <>
          {endpoint("start")}
          {endpoint("end")}
          {asset.has_audio && (
            <div className="take-scale">
              <button
                aria-label="单段静音"
                aria-pressed={!!take.muted}
                title={take.muted ? "取消单段静音" : "单段静音"}
                className="lib-action"
                onClick={() => updateTake(shotId, slot, take.id, { muted: !take.muted })}
              >
                {take.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
              </button>
              <input
                aria-label="单段音量"
                aria-valuetext={gain + "%"}
                type="range"
                min={0}
                max={2}
                step={0.05}
                style={progress(take.volume, 0, 2)}
                value={take.volume}
                onChange={(e) => updateTake(shotId, slot, take.id, { volume: Number(e.target.value) })}
              />
              <span>
                {take.muted ? "静音 · " : ""}
                {gain}%
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
