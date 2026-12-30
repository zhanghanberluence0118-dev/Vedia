import { useWorkbenchCommand } from "../lib/commands";
import { useEffect, useLayoutEffect, useState, useRef } from "react";
import {
  formatTimecode,
  formatDropTimecode,
  parsePosition,
  frameUs,
  nearestFrame,
  projectRate,
} from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { episodeLength } from "../lib/transport";
import { shotAt } from "../lib/timeline";
import type { AssembledShot } from "../types/vedia";

import { StepBack, StepForward, CircleAlert } from "lucide-react";
import { rates } from "../lib/formats";
import { seekTo } from "../lib/monitor";
import { composingText } from "../lib/documentInput";
import { PositionStill } from "./PositionStill";
import "../styles/jump.css";

// Display precision is milliseconds. Keep the underlying microsecond clock
// while the operator accepts a suggested position without retyping it.
type Target = { text: string; exactUs?: number };

export function Timecode({ shots }: { shots: AssembledShot[] }) {
  const total = episodeLength(shots);
  const fps = useWorkbenchStore((s) => s.project.settings.fps);
  const time = useWorkbenchStore((s) => s.playheadUs);
  const rate = useWorkbenchStore((s) => s.playbackRate);
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Target | null>(null);
  const stepUs = frameUs(fps);
  const next = draft ? (draft.exactUs ?? parsePosition(draft.text, fps, time, total)) : null;
  const valid = next != null && next >= 0 && next <= total;
  const index = valid ? shotAt(shots, next) : -1;
  const shot = shots[index];
  const df = valid ? formatDropTimecode(next, fps) : null;
  const previous =
    valid && shot
      ? next === shot.timeline_start_us
        ? shots[index - 1]?.timeline_start_us
        : shot.timeline_start_us
      : undefined;
  const following = shots[index + 1]?.timeline_start_us;
  function suggest(us: number) {
    const exactUs = Math.max(0, Math.min(total, Math.round(us)));
    setDraft({ text: formatTimecode(exactUs), exactUs });
  }
  function nudge(steps: number) {
    if (valid) suggest((nearestFrame(next, stepUs) + steps) * stepUs);
  }
  useLayoutEffect(() => {
    if (draft?.exactUs != null && dialog.current?.open) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    }
  }, [draft]);
  function open() {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel || !dialog.current || document.querySelector("dialog[open], [role=dialog]"))
      return;
    state.setIsPlaying(false);
    const current = formatTimecode(state.playheadUs);
    setDraft({ text: current, exactUs: state.playheadUs });
    dialog.current.showModal();
    input.current?.focus();
    requestAnimationFrame(() => {
      const field = input.current;
      if (dialog.current?.open && field && document.activeElement === field && field.value === current)
        field.select();
    });
  }
  function close() {
    const modal = dialog.current;
    if (!modal?.open) return;
    modal.close();
    setDraft(null);
    // WebKit may still route the next shortcut to the now-hidden input.
    const focus = document.activeElement;
    if (focus instanceof HTMLElement && modal.contains(focus)) focus.blur();
  }
  useWorkbenchCommand("timecode", open);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.code !== "KeyG" ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey ||
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        (e.target instanceof Element &&
          e.target.closest("input,textarea,select,[contenteditable=true]"))
      )
        return;
      e.preventDefault();
      open();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <>
      <button onClick={open} aria-keyshortcuts="G" title="跳转时间码 (G)" className="viewer-timecode">
        {formatTimecode(time)} <span className="viewer-total">/ {formatTimecode(total)}</span>
        {rate !== 1 && <span className="viewer-speed">{rate}×</span>}
      </button>
      <dialog
        ref={dialog}
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
        aria-label="跳转时间码"
        className="vd-modal jump-sheet"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid || !shot || composingText() || useWorkbenchStore.getState().busyLabel) return;
            seekTo(next);
            close();
          }}
        >
          <div className="jump-header">
            <h2>跳转时间码</h2>
            <span>{rates.find(([rate]) => rate === projectRate(fps))?.[1] ?? fps} fps</span>
          </div>
          <div className="jump-field">
            <input
              ref={input}
              aria-label="目标时间码"
              aria-invalid={!valid}
              aria-describedby="jump-help"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              value={draft?.text ?? ""}
              placeholder="00:00.000"
              onChange={(e) => setDraft({ text: e.currentTarget.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || composingText() || e.metaKey || e.ctrlKey || e.altKey)
                  return;
                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                  e.preventDefault();
                  nudge((e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1));
                }
              }}
            />
            <button
              type="button"
              className="vd-icon"
              aria-label="后退一帧"
              title="后退一帧 (↓)"
              disabled={!valid || next === 0}
              onClick={() => nudge(-1)}
            >
              <StepBack size={16} />
            </button>
            <button
              type="button"
              className="vd-icon"
              aria-label="前进一帧"
              title="前进一帧 (↑)"
              disabled={!valid || next === total}
              onClick={() => nudge(1)}
            >
              <StepForward size={16} />
            </button>
          </div>
          <div className="jump-cuts">
            <button className="vd-button is-quiet" type="button" onClick={() => suggest(0)}>
              片头
            </button>
            <button
              className="vd-button is-quiet"
              type="button"
              disabled={previous == null}
              onClick={() => previous != null && suggest(previous)}
            >
              上一切点
            </button>
            <button
              className="vd-button is-quiet"
              type="button"
              disabled={!valid || following == null}
              onClick={() => following != null && suggest(following)}
            >
              下一切点
            </button>
            <button className="vd-button is-quiet" type="button" onClick={() => suggest(total)}>
              片尾
            </button>
          </div>
          <div className="jump-target" role="status" aria-atomic="true">
            {valid && shot ? (
              <>
                <div className="jump-still position-preview" aria-hidden>
                  <PositionStill shot={shot} fps={fps} position={next} />
                </div>
                <div className="jump-destination">
                  <strong title={shot.title}>
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    {shot.title}
                  </strong>
                  <p>
                    <time>{formatTimecode(next)}</time>
                    <span>{nearestFrame(next, stepUs)}f</span>
                    {df && <span>{df} DF</span>}
                  </p>
                </div>
              </>
            ) : (
              <>
                <CircleAlert size={18} aria-hidden />
                <div role="alert">
                  {next == null ? "请输入有效的时间码" : "时间码超出本集范围"}
                  <p>00:00.000 – {formatTimecode(total)}</p>
                </div>
              </>
            )}
          </div>
          <p id="jump-help">
            输入秒数、01:23.400 或时分秒帧{formatDropTimecode(0, fps) ? "，丢帧用 00:10:00;00" : ""}。用
            +12f 前进 12 帧，-2 后退 2 秒。
          </p>
          <div className="vd-modal-actions">
            <span>↑ ↓ 逐帧 · ⇧ 加速至 10 帧</span>
            <button type="button" className="vd-button is-quiet" onClick={close}>
              取消
            </button>
            <button className="vd-button is-primary" disabled={!valid || !shot}>
              跳转
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
