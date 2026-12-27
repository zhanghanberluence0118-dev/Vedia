import { Play, Square, X } from "lucide-react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { markedBounds } from "../lib/transport";
import { formatTimecode } from "../lib/time";
export function RangeControls({ total }: { total: number }) {
  const marks = useWorkbenchStore((s) => s.marks);
  const playing = useWorkbenchStore((s) => s.loopRange?.marked);
  const { setMark, playMarked } = useWorkbenchStore.getState();
  const range = markedBounds(marks, total);
  const style =
    "rounded px-1.5 h-6 text-slate-300 aria-pressed:bg-sky-400/15 aria-pressed:text-sky-300 hover:bg-surface-800 disabled:opacity-40";
  return (
    <div className="flex items-center gap-0.5 pl-2 border-l border-surface-700">
      <button
        className={style}
        aria-pressed={marks.startUs != null}
        disabled={!total}
        title="设置入点 (I)"
        onClick={() => setMark("in")}
      >
        I
      </button>
      <button
        className={style}
        aria-pressed={marks.endUs != null}
        disabled={!total}
        title="设置出点，含当前帧 (O)"
        onClick={() => setMark("out")}
      >
        O
      </button>
      <button
        className={style + " flex gap-1 items-center"}
        aria-pressed={!!playing}
        aria-label="区间循环"
        title={
          range
            ? formatTimecode(range.startUs) +
              " – " +
              formatTimecode(range.endUs) +
              " · 区间循环 (Shift+Space)"
            : "先设入点或出点"
        }
        disabled={!range}
        onClick={playMarked}
      >
        {playing ? <Square size={12} /> : <Play size={12} />}
        {range ? formatTimecode(range.endUs - range.startUs) : "区间"}
      </button>
      <button
        disabled={marks.startUs == null && marks.endUs == null}
        className={style}
        title="清除标记 (Alt+X)"
        onClick={() => setMark("clear")}
      >
        <X size={12} />
      </button>
    </div>
  );
}
