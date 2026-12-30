import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  Maximize,
  Minimize,
  Pause,
  Play,
  Repeat2,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
} from "lucide-react";
import { formatTimecode, frameUs } from "../lib/time";
import { scrubTime, seekFrames, seekShot, seekTo, togglePlayback } from "../lib/monitor";
import { episodeLength } from "../lib/transport";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { Timecode } from "./Timecode";

function Scrubber({ total }: { total: number }) {
  const now = useStore((s) => s.playheadUs);
  const fps = useStore((s) => s.project.settings.fps);
  const marks = useStore((s) => s.marks);
  const [hover, setHover] = useState<number | null>(null);
  type Position = Pick<
    ReturnType<typeof useStore.getState>,
    "project" | "playheadUs" | "selectedShotIds" | "selectedShotId" | "selectionAnchorId"
  >;
  const active = useRef<{ id: number; element: HTMLDivElement; from: Position } | null>(null);
  function cancelDrag() {
    const drag = active.current;
    if (!drag) return;
    active.current = null;
    if (drag.element.hasPointerCapture(drag.id)) drag.element.releasePointerCapture(drag.id);
    setHover(null);
    const s = useStore.getState(),
      previous = drag.from;
    if (s.project !== previous.project || s.busyLabel) return;
    s.setPlayheadUs(previous.playheadUs);
    s.setSelectedShots(
      previous.selectedShotIds,
      previous.selectedShotId ?? undefined,
      previous.selectionAnchorId ?? undefined,
    );
  }
  useEffect(() => {
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !active.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancelDrag);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancelDrag);
    };
  }, []);
  const frame = frameUs(fps);
  const percent = (time: number) =>
    total ? Math.max(0, Math.min(100, (time / total) * 100)) + "%" : "0%";
  const value = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return scrubTime((e.clientX - rect.left) / Math.max(1, rect.width), total, frame);
  };
  function end(e: PointerEvent<HTMLDivElement>, cancel = false) {
    const drag = active.current;
    if (!drag || e.pointerId !== drag.id) return;
    if (cancel || drag.from.project !== useStore.getState().project || useStore.getState().busyLabel)
      return cancelDrag();
    active.current = null;
    if (e.currentTarget.hasPointerCapture(drag.id)) e.currentTarget.releasePointerCapture(drag.id);
    seekTo(value(e));
    setHover(null);
  }
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (!total || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    if (e.key === "Home" || e.key === "End") seekTo(e.key === "Home" ? 0 : total);
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
      seekFrames((e.shiftKey ? 10 : 1) * (e.key === "ArrowLeft" ? -1 : 1));
    else if (e.key === "PageUp" || e.key === "PageDown") seekShot(e.key === "PageUp" ? -1 : 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <div
      role="slider"
      aria-label="预览播放位置"
      aria-orientation="horizontal"
      aria-valuemin={0}
      aria-valuemax={total / 1e6}
      aria-valuenow={Math.min(total, now) / 1e6}
      aria-valuetext={formatTimecode(now)}
      aria-disabled={!total}
      className="viewer-scrub"
      tabIndex={total ? 0 : -1}
      onKeyDown={navigate}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary || !total || useStore.getState().busyLabel) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const { project, playheadUs, selectedShotIds, selectedShotId, selectionAnchorId } =
          useStore.getState();
        active.current = {
          id: e.pointerId,
          element: e.currentTarget,
          from: { project, playheadUs, selectedShotIds, selectedShotId, selectionAnchorId },
        };
        seekTo(value(e));
      }}
      onPointerMove={(e) => {
        if (!total || !e.isPrimary) return;
        const time = value(e);
        setHover(time);
        const drag = active.current;
        if (!drag || drag.id !== e.pointerId) return;
        const s = useStore.getState();
        if (s.busyLabel || s.project !== drag.from.project) return cancelDrag();
        if (time !== s.playheadUs) seekTo(time);
      }}
      onPointerLeave={() => {
        if (!active.current) setHover(null);
      }}
      onPointerUp={(e) => end(e)}
      onPointerCancel={(e) => end(e, true)}
      onLostPointerCapture={(e) => end(e, true)}
    >
      <div className="viewer-rail">
        <span style={{ width: percent(now) }} />
        {(marks.startUs != null || marks.endUs != null) && (
          <i
            style={{
              left: percent(marks.startUs ?? 0),
              right: "calc(100% - " + percent(marks.endUs ?? total) + ")",
            }}
          />
        )}
        <b style={{ left: percent(now) }} />
      </div>
      {hover != null && (
        <span
          aria-hidden="true"
          className="viewer-seek-hint"
          style={{ left: "clamp(42px," + percent(hover) + ",100% - 42px)" }}
        >
          {formatTimecode(hover)}
        </span>
      )}
    </div>
  );
}

export function MonitorTransport({
  shots,
  index,
  cinema,
  large,
}: {
  shots: AssembledShot[];
  index: number;
  cinema: boolean;
  large: () => void;
}) {
  const playing = useStore((s) => s.isPlaying);
  const context = useStore((s) => s.contextLoopEnabled);
  const total = episodeLength(shots);
  return (
    <div className="viewer-transport">
      <Scrubber total={total} />
      <div className="viewer-controls">
        <Timecode shots={shots} />
        <div className="viewer-playback">
          <button
            className="vd-icon"
            disabled={index <= 0}
            aria-label="上一镜头"
            title="上一镜头 (←)"
            onClick={() => seekShot(-1)}
          >
            <SkipBack size={16} />
          </button>
          <button
            className="vd-icon viewer-frame-step"
            disabled={!total}
            aria-label="上一帧"
            title="上一帧 (,)"
            onClick={() => seekFrames(-1)}
          >
            <StepBack size={15} />
          </button>
          <button
            className="viewer-play"
            disabled={!total}
            aria-label={playing ? "暂停" : "播放"}
            aria-keyshortcuts="Space"
            title="播放 / 暂停 (Space)"
            onClick={togglePlayback}
          >
            {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
          </button>
          <button
            className="vd-icon viewer-frame-step"
            disabled={!total}
            aria-label="下一帧"
            title="下一帧 (.)"
            onClick={() => seekFrames(1)}
          >
            <StepForward size={15} />
          </button>
          <button
            className="vd-icon"
            disabled={index >= shots.length - 1}
            aria-label="下一镜头"
            title="下一镜头 (→)"
            onClick={() => seekShot(1)}
          >
            <SkipForward size={16} />
          </button>
        </div>
        <div className="viewer-play-options">
          <button
            className="viewer-context"
            aria-pressed={context}
            aria-label="接戏连播 ±1s"
            onClick={useStore.getState().toggleContextLoop}
            title="切换版本时，连同相邻镜头的前后各一秒循环播放"
          >
            <Repeat2 size={16} />
            <span>接戏连播 ±1s</span>
          </button>
          <button
            className="vd-icon"
            title="大屏监视器 (F)"
            aria-pressed={cinema}
            aria-label={cinema ? "退出大屏" : "大屏监视器"}
            aria-keyshortcuts="F"
            onClick={large}
          >
            {cinema ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        </div>
      </div>
    </div>
  );
}
