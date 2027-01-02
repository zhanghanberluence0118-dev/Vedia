import { useState } from "react";
import { CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import { jumpTarget, type QcFinding, type QcSeverity } from "../lib/qc";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { Modal } from "./Modal";
import { useQcReport } from "./QcBadge";
import "../styles/production.css";

const icons = { blocking: CircleAlert, warning: TriangleAlert, info: Info };
const names = { blocking: "阻断", warning: "警告", info: "提示" };

export default function QcPanel({ close }: { close: () => void }) {
  const project = useWorkbenchStore((s) => s.project);
  const { findings, summary } = useQcReport(project);
  const [filter, setFilter] = useState<QcSeverity | "all">("all");
  const visible = findings.filter((item) => filter === "all" || item.severity === filter);

  function visit(finding: QcFinding) {
    const target = jumpTarget(finding);
    const state = useWorkbenchStore.getState();
    state.setIsPlaying(false);
    if (target.shotId) state.selectShot(target.shotId, false);
    state.setPlayheadUs(target.timeUs);
    close();
  }

  return (
    <Modal label="成片质检" close={close} className="production-sheet">
      <header className="production-head">
        <div>
          <h2>成片质检</h2>
          <p>按阻断、警告和提示列出当前集问题。点击可跳到对应镜头与时间码，导出仍可继续。</p>
        </div>
        <button className="vd-icon" aria-label="关闭成片质检" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="production-toolbar" role="tablist" aria-label="质检级别">
        {(["all", "blocking", "warning", "info"] as const).map((level) => (
          <button
            key={level}
            role="tab"
            aria-selected={filter === level}
            onClick={() => setFilter(level)}
          >
            {level === "all" ? `全部 ${summary.total}` : `${names[level]} ${summary[level]}`}
          </button>
        ))}
      </div>
      {!visible.length ? (
        <p className="production-empty">{findings.length ? "这一级没有问题" : "当前集未发现质检问题"}</p>
      ) : (
        <ul className="qc-list">
          {visible.map((finding) => {
            const Icon = icons[finding.severity];
            return (
              <li key={finding.id} data-severity={finding.severity}>
                <Icon size={15} aria-hidden />
                <div>
                  <strong>
                    {names[finding.severity]} · {finding.label}
                  </strong>
                  <p>{finding.detail}</p>
                  <span>{formatTimecode(finding.timeUs)}</span>
                </div>
                <button className="vd-button is-quiet" onClick={() => visit(finding)}>
                  定位
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
