import { useWorkbenchCommand } from "../lib/commands";
import { useEffect, useState, useRef } from "react";
import { formatTimecode, formatDropTimecode, parsePosition, frameUs, nearestFrame } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { episodeLength } from "../lib/transport";
import { shotAt } from "../lib/timeline";
import type { AssembledShot } from "../types/vedia";

export function Timecode({ shots }: { shots: AssembledShot[] }) {
  const total = episodeLength(shots);
  const fps = useWorkbenchStore((s) => s.project.settings.fps);
  const time = useWorkbenchStore((s) => s.playheadUs);
  const rate = useWorkbenchStore((s) => s.playbackRate);
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const next = parsePosition(query, fps, time);
  const valid = next != null && next >= 0 && next <= total;
  const shot = valid ? shots[shotAt(shots, next)] : null;
  const df = valid ? formatDropTimecode(next, fps) : null;
  function open() {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel || !dialog.current || document.querySelector("dialog[open], [role=dialog]"))
      return;
    state.setIsPlaying(false);
    const current = formatTimecode(state.playheadUs);
    setQuery(current);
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
        className="w-[430px] rounded-xl text-slate-200 border border-surface-700 bg-surface-900 backdrop:bg-black/65"
      >
        <form
          className="space-y-4 text-xs p-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid || !shot) return;
            const s = useWorkbenchStore.getState();
            s.selectShot(shot.shot_id, false);
            s.setPlayheadUs(next);
            close();
          }}
        >
          <h2 className="font-semibold text-base">跳转时间码</h2>
          <input
            ref={input}
            aria-label="目标时间码"
            value={query}
            className="w-full font-mono text-xl bg-surface-950 border border-surface-700 rounded px-3 py-2"
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
          <p className="text-slate-400 leading-relaxed">
            可输入秒数、01:23.400 或时分秒帧。输入 +12f 前进 12 帧，-2 后退 2 秒。
            {formatDropTimecode(0, fps) && "丢帧时间码可用 00:10:00;00。"}
          </p>
          {valid && shot ? (
            <p className="truncate text-indigo-300">
              {formatTimecode(next)} · {nearestFrame(next, frameUs(fps))}f · {df && df + " DF · "}
              {shot.title}
            </p>
          ) : (
            <p role="alert" className="text-amber-300">
              时间码无效或超出本集范围
            </p>
          )}
          <div className="flex justify-end gap-4">
            <button type="button" onClick={close}>
              取消
            </button>
            <button
              className="px-4 py-2 rounded bg-indigo-600 disabled:opacity-40"
              disabled={!valid || !shot}
            >
              跳转
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
