import { useCallback, useEffect, useMemo, useState } from "react";
import { Scissors, Link2, Trash2 } from "lucide-react";
import { planRipple, type RipplePlan } from "../lib/ripple";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { cutIndex, joinAt } from "../lib/split";
import { formatTimecode, frameUs } from "../lib/time";

import { useWorkbenchCommand } from "../lib/commands";
import { Modal } from "./Modal";
import { acceptsTimelineShortcut } from "./useTimelineView";

function RippleDialog({ plan, close }: { plan: RipplePlan; close: () => void }) {
  const stale = useWorkbenchStore((s) => s.project !== plan.project || s.marks !== plan.marks);
  const busy = useWorkbenchStore((s) => s.busyLabel);
  const apply = useWorkbenchStore((s) => s.applyRipple);
  const duration = plan.endUs - plan.startUs;
  return (
    <Modal label="波纹删除区间" close={close} className="vtl-ripple">
      <h2>波纹删除区间</h2>
      <dl>
        <dt>移除区间</dt>
        <dd>
          {formatTimecode(plan.startUs)} 至 {formatTimecode(plan.endUs)}
        </dd>
        <dt>后续镜头前移</dt>
        <dd>{formatTimecode(duration)}</dd>
        <dt>整集时长</dt>
        <dd>
          {formatTimecode(plan.total)} → {formatTimecode(plan.total - duration)}
        </dd>
      </dl>
      <p>
        移除 {plan.removed} 个完整镜头，裁剪 {plan.trimmed} 个镜头。区间内的 {plan.reviews}{" "}
        条批注将一并移除。
      </p>
      {plan.music > 0 && <p>配乐时间保持不变，请检查接缝和片尾。</p>}
      <p>
        {plan.existing ? "可从已有剪辑方案恢复" : "将自动保存剪辑方案"}「{plan.safety.name}」。
      </p>
      {stale && <p role="alert">时间线已变化，请重新确认删除区间。</p>}
      <footer className="vd-modal-actions">
        <button className="vd-button" onClick={close}>
          取消
        </button>
        <button
          disabled={!!busy || stale}
          className="vd-button is-danger"
          onClick={() => {
            apply(plan);
            close();
          }}
        >
          确认波纹删除
        </button>
      </footer>
    </Modal>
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
  useWorkbenchCommand("ripple", openRipple);
  const frame = frameUs(project.settings.fps);
  // Don't re-render on every playback tick between cuts.
  const at = useWorkbenchStore((s) => cutIndex(shots, s.playheadUs, frame));
  const available = useMemo(
    () => at > 0 && !("error" in joinAt(project, shots, shots[at].timeline_start_us)),
    [at, project, shots],
  );

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (!acceptsTimelineShortcut(e)) return;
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

  return (
    <>
      <button
        title="在播放头分割镜头 (Cmd / Ctrl + B)"
        aria-label="分割镜头"
        disabled={!!busy || !shots.length}
        className="vd-icon"
        aria-keyshortcuts="Meta+B Control+B"
        onClick={splitAtPlayhead}
      >
        <Scissors size={16} />
      </button>
      <button
        title="合并连续片段 (Cmd / Ctrl + Shift + B)"
        aria-label="合并连续片段"
        disabled={!!busy || shots.length < 2}
        className="vd-icon"
        aria-keyshortcuts="Meta+Shift+B Control+Shift+B"
        data-can-join={available || undefined}
        onClick={joinAtPlayhead}
      >
        <Link2 size={16} />
      </button>
      {marked && (
        <button
          disabled={!!busy}
          className="vd-icon vtl-ripple-trigger"
          aria-keyshortcuts="Shift+Delete Shift+Backspace"
          aria-label="波纹删除区间"
          title="波纹删除标记区间 (Shift + Delete / 退格)"
          onClick={openRipple}
        >
          <Trash2 size={16} />
        </button>
      )}
      {pending && <RippleDialog plan={pending} close={() => setPending(null)} />}
    </>
  );
}
