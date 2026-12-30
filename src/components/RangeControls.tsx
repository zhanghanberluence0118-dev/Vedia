import { Play, Square, X } from "lucide-react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { markedBounds } from "../lib/transport";
import { formatTimecode } from "../lib/time";

export function RangeControls({ total }: { total: number }) {
  const marks = useWorkbenchStore((s) => s.marks);
  const playing = useWorkbenchStore((s) => !!s.loopRange?.marked);
  const { setMark, playMarked } = useWorkbenchStore.getState();
  const range = markedBounds(marks, total);
  const label = range
    ? formatTimecode(range.startUs) + " 至 " + formatTimecode(range.endUs)
    : "先设入点或出点";
  return (
    <div className="vtl-range-tools" role="group" aria-label="区间标记">
      <button
        className="vd-icon"
        aria-pressed={marks.startUs != null}
        disabled={!total}
        title="设置入点 (I)"
        aria-keyshortcuts="I"
        aria-label="设置入点"
        onClick={() => setMark("in")}
      >
        I
      </button>
      <button
        className="vd-icon"
        aria-pressed={marks.endUs != null}
        disabled={!total}
        title="设置出点，含当前帧 (O)"
        aria-keyshortcuts="O"
        aria-label="设置出点"
        onClick={() => setMark("out")}
      >
        O
      </button>
      <button
        className="vtl-action vtl-loop"
        aria-pressed={playing}
        aria-label="区间循环"
        aria-keyshortcuts="Shift+Space"
        title={label + " · 区间循环 (Shift+Space)"}
        disabled={!range}
        onClick={playMarked}
      >
        {playing ? <Square size={14} /> : <Play size={14} />}
        <span>{range ? formatTimecode(range.endUs - range.startUs) : "区间"}</span>
      </button>
      {(marks.startUs != null || marks.endUs != null) && (
        <button
          className="vd-icon"
          aria-label="清除标记"
          title="清除标记 (Alt+X)"
          aria-keyshortcuts="Alt+X"
          onClick={() => setMark("clear")}
        >
          <X size={15} />
        </button>
      )}
    </div>
  );
}
