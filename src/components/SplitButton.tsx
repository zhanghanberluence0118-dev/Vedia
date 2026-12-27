import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Scissors, Link2, Trash2 } from "lucide-react";
import { planRipple, type RipplePlan } from "../lib/ripple";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { cutIndex, joinAt } from "../lib/split";
import { formatTimecode, frameUs } from "../lib/time";

function acceptsShortcuts(e: KeyboardEvent) {
  return (
    !e.defaultPrevented &&
    !e.isComposing &&
    !e.altKey &&
    !useWorkbenchStore.getState().busyLabel &&
    !document.querySelector('dialog[open], [role="dialog"]') &&
    !(
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable || e.target.closest("input, textarea, select"))
    )
  );
}

function RippleDialog({ plan, close }: { plan: RipplePlan; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useWorkbenchStore((s) => s.busyLabel);
  const apply = useWorkbenchStore((s) => s.applyRipple);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const duration = plan.endUs - plan.startUs;
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="波纹删除区间"
      className="w-[410px] p-5 space-y-4 rounded-xl text-sm text-slate-200 whitespace-normal border border-surface-700 bg-surface-900 shadow-xl backdrop:bg-black/60"
    >
      <h2 className="font-semibold text-base">波纹删除区间</h2>
      <div className="rounded-lg bg-surface-950 p-3 space-y-2 text-xs">
        <div className="flex justify-between">
          <span>移除区间</span>
          <span className="font-mono text-rose-300">
            {formatTimecode(plan.startUs)} – {formatTimecode(plan.endUs)}
          </span>
        </div>
        <div className="flex justify-between">
          <span>后续镜头前移</span>
          <span className="font-mono">{formatTimecode(duration)}</span>
        </div>
        <div className="flex justify-between">
          <span>整集时长</span>
          <span className="font-mono">
            {formatTimecode(plan.total)} → {formatTimecode(plan.total - duration)}
          </span>
        </div>
      </div>
      <p>
        移除 {plan.removed} 个完整镜头，裁剪 {plan.trimmed} 个镜头。区间内的 {plan.reviews}{" "}
        条批注将一并移除。
      </p>
      {plan.music > 0 && <p className="text-xs text-amber-300">配乐时间保持不变，请检查接缝和片尾。</p>}
      <p className="text-xs text-slate-400 break-all">
        {plan.existing ? "可从已有剪辑方案恢复" : "将自动保存剪辑方案"}「{plan.safety.name}」。
      </p>
      <div className="flex justify-end items-center gap-4 text-xs">
        <button onClick={close}>取消</button>
        <button
          disabled={!!busy}
          onClick={() => {
            apply(plan);
            close();
          }}
          className="bg-rose-600 hover:bg-rose-500 disabled:opacity-50 px-3 py-2 rounded text-white"
        >
          确认波纹删除
        </button>
      </div>
    </dialog>
  );
}

export function SplitButton({ shots }: { shots: AssembledShot[] }) {
  const project = useWorkbenchStore((s) => s.project);
  const busy = useWorkbenchStore((s) => s.busyLabel);
  const { splitAtPlayhead, joinAtPlayhead } = useWorkbenchStore.getState();
  const marked = useWorkbenchStore((s) => s.marks.startUs != null && s.marks.endUs != null);
  const [pending, setPending] = useState<RipplePlan | null>(null);
  const openRipple = useCallback(() => {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel) return;
    const plan = planRipple(state.project, assembleEpisode(state.project), state.marks);
    if ("error" in plan) {
      state.showToast("info", plan.error);
      return;
    }
    state.setIsPlaying(false);
    setPending(plan);
  }, []);
  const frame = frameUs(project.settings.fps);
  // Don't re-render on every playback tick between cuts.
  const at = useWorkbenchStore((s) => cutIndex(shots, s.playheadUs, frame));
  const available = useMemo(
    () => at > 0 && !("error" in joinAt(project, shots, shots[at].timeline_start_us)),
    [at, project, shots],
  );

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!acceptsShortcuts(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyB") {
        e.preventDefault();
        if (e.repeat) return;
        if (e.shiftKey) joinAtPlayhead();
        else splitAtPlayhead();
      } else if (
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.key === "Delete" || e.key === "Backspace")
      ) {
        e.preventDefault();
        if (!e.repeat) openRipple();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [splitAtPlayhead, joinAtPlayhead, openRipple]);

  const style = "p-1 rounded hover:bg-surface-700 hover:text-white disabled:opacity-40";
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button
        title="在播放头分割镜头 (Cmd / Ctrl + B)"
        aria-label="分割镜头"
        disabled={!!busy || !shots.length}
        className={style}
        onClick={splitAtPlayhead}
      >
        <Scissors size={14} />
      </button>
      <button
        title="合并连续片段 (Cmd / Ctrl + Shift + B)"
        aria-label="合并连续片段"
        disabled={!!busy || shots.length < 2}
        className={style + (available ? " bg-emerald-500/15 text-emerald-300" : "")}
        onClick={joinAtPlayhead}
      >
        <Link2 size={14} />
      </button>
      {marked && (
        <button
          disabled={!!busy}
          className={style + " text-rose-300"}
          aria-label="波纹删除区间"
          title="波纹删除标记区间 (Shift + Delete / 退格)"
          onClick={openRipple}
        >
          <Trash2 size={14} />
        </button>
      )}
      {pending && <RippleDialog plan={pending} close={() => setPending(null)} />}
    </div>
  );
}
