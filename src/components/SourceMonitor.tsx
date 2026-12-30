import { useEffect, useLayoutEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  ChevronLeft,
  ChevronRight,
  MessageSquareText,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { formatTimecode } from "../lib/time";
import { sourceGrid, validTrim, type SourceTrim } from "../lib/source";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Take } from "../types/vedia";
import { Modal } from "./Modal";
import { PreviewChoice, SourceMedia, useSourceMedia } from "./SourceMedia";
import { SourceRange, type MarkedRange } from "./SourceRange";

export interface SourceSession extends Pick<SourceTrim, "project" | "shotId" | "slot"> {
  take: Take;
  asset: Asset;
  active: boolean;
}

export function SourceMonitor({
  session,
  close,
  onChoose,
}: {
  session: SourceSession;
  close: () => void;
  onChoose?: () => void;
}) {
  const { take, asset, project, shotId, slot, active } = session;
  const duration = asset.duration_us;
  const grid = useMemo(
    () => sourceGrid(duration, project.settings.fps),
    [duration, project.settings.fps],
  );
  const original = { start: take.trim_in_us, end: take.trim_out_us };
  const [selection, range] = useState(original);
  const { start, end } = selection;
  const [time, display] = useState(original.start);
  const [playing, play] = useState(false);
  const [loop, repeat] = useState(false);
  const [muted, mute] = useState(!!take.muted);
  const [playError, setError] = useState(false);
  const clip = useSourceMedia(asset, original.start, take.volume);
  const { media, cursor, preview, unavailable } = clip;
  const stale = useWorkbenchStore((s) => s.project !== project || s.selectedShotId !== shotId);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const changed = start !== original.start || end !== original.end;
  const valid = validTrim(start, end, duration);
  const disabled = busy || unavailable || stale || !valid;
  const issue = stale
    ? "工程或镜头已变化，请重新打开。"
    : !valid
      ? "请至少保留 0.1 秒。"
      : playError
        ? "播放中断，请重试。"
        : "";
  function pause() {
    media.current?.pause();
    play(false);
  }
  function seek(us: number) {
    pause();
    const target = Math.max(0, Math.min(duration - 1, us));
    clip.seek(target);
    display(target);
  }
  function step(delta: number) {
    seek(grid.at(Math.min(grid.count - 1, grid.frameAt(cursor.current) + delta)));
  }
  function update(next: MarkedRange, position: number) {
    range(next);
    seek(position);
  }
  function mark(side: "in" | "out") {
    const index = grid.frameAt(cursor.current);
    const at = grid.at(index);
    const until = grid.at(index + 1);
    if (side === "in") update({ start: at, end: at >= end ? duration : end }, at);
    else update({ start: until <= start ? 0 : start, end: until }, at);
  }
  function toggle() {
    if (playing) return pause();
    if (disabled) return;
    if (cursor.current < start || cursor.current >= grid.endFrame(end)) seek(start);
    setError(false);
    const el = media.current;
    if (el)
      void el.play().catch((error) => {
        if (
          error.name === "AbortError" ||
          media.current !== el ||
          el.getAttribute("src") !== preview.url
        )
          return;
        setError(true);
        play(false);
      });
    play(true);
  }
  useLayoutEffect(() => {
    if (disabled) pause();
  }, [disabled]);
  useLayoutEffect(() => {
    pause();
    setError(false);
  }, [preview.url]);
  useEffect(() => {
    function hide() {
      if (document.hidden) pause();
    }
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    // For a still image there is no media clock. Use elapsed time between
    // frames so playback speed remains independent of the display refresh rate.
    let origin = performance.now() - cursor.current / 1000;
    const tick = () => {
      const el = media.current;
      const us = Math.round(el ? el.currentTime * 1e6 : (performance.now() - origin) * 1000);
      if (us >= end || el?.ended) {
        if (!loop) {
          seek(Math.max(start, grid.endFrame(end)));
          return;
        }
        clip.seek(start);
        display(start);
        origin = performance.now() - start / 1000;
        if (el?.paused) void el.play().catch(() => play(false));
      } else if (!el || el.readyState) {
        cursor.current = us;
        display(grid.at(grid.frameAt(us)));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, start, end, loop, grid]);

  function apply(choose: boolean) {
    if (disabled) return;
    pause();
    useWorkbenchStore.getState().applySourceTrim({
      project,
      shotId,
      slot,
      takeId: take.id,
      trim_in_us: start,
      trim_out_us: end,
      choose,
    });
    close();
    if (choose) onChoose?.();
  }

  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const delta = e.shiftKey ? 10 : 1;
    switch (e.code) {
      case "Space":
        if (!e.repeat) toggle();
        break;
      case "KeyI":
        if (!e.repeat) e.shiftKey ? seek(start) : mark("in");
        break;
      case "KeyO":
        if (!e.repeat) e.shiftKey ? seek(grid.endFrame(end)) : mark("out");
        break;
      case "Comma":
      case "ArrowLeft":
        step(-delta);
        break;
      case "Period":
      case "ArrowRight":
        step(delta);
        break;
      case "Home":
        seek(0);
        break;
      case "End":
        seek(grid.at(grid.count - 1));
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <Modal label="源监视器" close={close} className="lib-dialog source-dialog">
      <div className="source-edit" onKeyDown={key}>
        <div className="source-header">
          <h2>源监视器</h2>
          <span className="source-label truncate" title={take.label}>
            {active ? "当前" : "候选"} · {take.label}
          </span>
          <span className="source-file truncate" title={asset.file_name}>
            {asset.file_name}
          </span>
          <PreviewChoice clip={clip} />
          <button className="vd-icon" aria-label="关闭源监视器" title="关闭源监视器" onClick={close}>
            <X size={17} />
          </button>
        </div>
        <div className="source-stage" data-kind={asset.kind}>
          <SourceMedia clip={clip} muted={muted} />
          {asset.kind === "audio" && !unavailable && (
            <div
              className="source-needle"
              style={{ left: (100 * time) / Math.max(duration, 1) + "%" }}
            />
          )}
        </div>
        {take.note && (
          <p className="source-memo" title={take.note}>
            <MessageSquareText size={15} />
            <span className="truncate">{take.note}</span>
          </p>
        )}
        <div className="source-transport">
          <div className="source-clock">
            <span aria-label="源片时间">{formatTimecode(time)}</span>
            <span className="source-total"> / {formatTimecode(duration)}</span>
          </div>
          <div className="source-playback">
            <button className="vd-icon" title="上一帧 (,)" aria-label="上一帧" onClick={() => step(-1)}>
              <ChevronLeft size={17} />
            </button>
            <button
              className="vd-icon source-play"
              disabled={disabled}
              onClick={toggle}
              title="播放或暂停 (空格)"
              aria-label={playing ? "暂停源片" : "播放源片"}
            >
              {playing ? (
                <Pause size={17} fill="currentColor" />
              ) : (
                <Play size={17} fill="currentColor" />
              )}
            </button>
            <button className="vd-icon" title="下一帧 (.)" aria-label="下一帧" onClick={() => step(1)}>
              <ChevronRight size={17} />
            </button>
          </div>
          <div className="source-options">
            <button
              className="vd-icon"
              aria-label="循环源片区间"
              title="循环源片区间"
              aria-pressed={loop}
              onClick={() => repeat(!loop)}
            >
              <Repeat size={16} />
            </button>
            {asset.has_audio && (
              <button
                className="vd-icon"
                aria-label="仅试听静音"
                title={"仅影响源片试听 · 当前音量 " + Math.round(Math.min(1, take.volume) * 100) + "%"}
                aria-pressed={muted}
                onClick={() => mute(!muted)}
              >
                {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
              </button>
            )}
          </div>
        </div>
        <SourceRange grid={grid} time={time} selection={selection} seek={seek} update={update} />
        <div className="source-markers">
          <button className="vd-button" title="设为入点" onClick={() => mark("in")}>
            入点 <kbd>I</kbd>
          </button>
          <button className="lib-action" title="跳到入点" onClick={() => seek(start)}>
            {formatTimecode(start)}
          </button>
          <span className="source-length">
            选段 <span>{formatTimecode(end - start)}</span>
          </span>
          <button
            className="lib-action"
            title="跳到出点前一帧"
            onClick={() => seek(grid.endFrame(end))}
          >
            {formatTimecode(end)}
          </button>
          <button className="vd-button" title="包含当前帧" onClick={() => mark("out")}>
            出点 <kbd>O</kbd>
          </button>
        </div>
        <div className="source-footer">
          <div className="source-mark-reset">
            <button className="lib-action" onClick={() => update({ start: 0, end: duration }, 0)}>
              全片
            </button>
            <button className="lib-action" onClick={() => update(original, original.start)}>
              <RotateCcw size={14} />
              复位
            </button>
          </div>
          {issue ? (
            <span className="source-issue" role="alert">
              {issue}
            </span>
          ) : (
            <span className="source-hint">← → 逐帧 · 出点含当前帧</span>
          )}
          <div className="source-actions">
            <button className="vd-button is-quiet" onClick={close}>
              取消
            </button>
            <button
              className={"vd-button" + (active ? " is-primary" : "")}
              disabled={disabled || !changed}
              onClick={() => apply(false)}
            >
              应用裁剪
            </button>
            {!active && (
              <button className="vd-button is-primary" disabled={disabled} onClick={() => apply(true)}>
                裁剪并选用
              </button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
