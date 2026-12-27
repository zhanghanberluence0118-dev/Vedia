import { useEffect, useMemo } from "react";
import { Scissors, Link2 } from "lucide-react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { cutIndex, joinAt } from "../lib/split";
import { frameUs } from "../lib/time";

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

export function SplitButton({ shots }: { shots: AssembledShot[] }) {
  const project = useWorkbenchStore((s) => s.project);
  const busy = useWorkbenchStore((s) => s.busyLabel);
  const { splitAtPlayhead, joinAtPlayhead } = useWorkbenchStore.getState();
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
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [splitAtPlayhead, joinAtPlayhead]);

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
    </div>
  );
}
