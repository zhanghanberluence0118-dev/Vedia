import { useMemo, useState } from "react";
import { X } from "lucide-react";
import {
  defaultRenameRule,
  previewRename,
  renameChanges,
  type RenamePattern,
  type RenameRule,
  type RenameScope,
} from "../lib/shotRename";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { Modal } from "./Modal";
import "../styles/production.css";

export default function ShotRenameDialog({ close }: { close: () => void }) {
  const project = useWorkbenchStore((s) => s.project);
  const selected = useWorkbenchStore((s) => s.selectedShotIds);
  const [rule, setRule] = useState<RenameRule>(defaultRenameRule);
  const [scope, setScope] = useState<RenameScope>(selected.length > 1 ? "selection" : "episode");
  const rows = useMemo(() => previewRename(project, rule, scope, selected), [project, rule, scope, selected]);
  const changes = renameChanges(rows);

  function patch(next: Partial<RenameRule>) {
    setRule((current) => ({ ...current, ...next }));
  }

  function apply() {
    if (!changes.length) return;
    useWorkbenchStore.getState().renameShotTitles(changes);
    useWorkbenchStore.getState().showToast("success", "已整理 " + changes.length + " 个镜头标题，可撤销");
    close();
  }

  return (
    <Modal label="批量整理镜号" close={close} className="production-sheet">
      <header className="production-head">
        <div>
          <h2>批量整理镜号</h2>
          <p>按场次或集数生成镜号，先预览再写入。整批修改可以一次撤销。</p>
        </div>
        <button className="vd-icon" aria-label="关闭批量整理镜号" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="production-grid">
        <label>
          规则
          <select
            value={rule.pattern}
            aria-label="镜号规则"
            onChange={(e) => {
              const pattern = e.target.value as RenamePattern;
              patch({
                pattern,
                prefix: pattern === "episode-shot" ? "EP" : pattern === "custom" ? "" : "S",
                pad: pattern === "episode-shot" ? 3 : 2,
              });
            }}
          >
            <option value="scene-shot">场-镜，例如 S01-01</option>
            <option value="episode-shot">集-流水号，例如 EP01-001</option>
            <option value="custom">自定义前缀</option>
          </select>
        </label>
        <label>
          前缀
          <input value={rule.prefix} maxLength={12} aria-label="镜号前缀" onChange={(e) => patch({ prefix: e.target.value })} />
        </label>
        <label>
          起始编号
          <input
            type="number"
            min={0}
            value={rule.start}
            aria-label="起始编号"
            onChange={(e) => patch({ start: Number(e.target.value) })}
          />
        </label>
        <label>
          编号位数
          <input
            type="number"
            min={1}
            max={6}
            value={rule.pad}
            aria-label="编号位数"
            onChange={(e) => patch({ pad: Number(e.target.value) })}
          />
        </label>
        <label>
          范围
          <select
            value={scope}
            aria-label="整理范围"
            onChange={(e) => setScope(e.target.value === "selection" ? "selection" : "episode")}
          >
            <option value="episode">当前集全部镜头</option>
            <option value="selection">仅选中镜头</option>
          </select>
        </label>
        <label className="production-check">
          <input
            type="checkbox"
            checked={rule.keepTitle}
            onChange={(e) => patch({ keepTitle: e.target.checked })}
          />
          保留原标题并加在镜号后
        </label>
      </div>
      <div className="rename-preview" role="table" aria-label="镜号预览">
        <div className="rename-preview-head" role="row">
          <span>场/镜</span>
          <span>当前标题</span>
          <span>整理后</span>
        </div>
        {rows.map((row) => (
          <div key={row.shotId} role="row" data-skip={!row.selected || undefined}>
            <span>
              {row.scene}-{row.shot}
            </span>
            <span>{row.before || "未命名镜头"}</span>
            <span>{row.selected ? row.after : "保持原样"}</span>
          </div>
        ))}
      </div>
      <div className="production-actions">
        <button className="vd-button" onClick={close}>
          取消
        </button>
        <button className="vd-button is-primary" disabled={!changes.length} onClick={apply}>
          应用 {changes.length} 项
        </button>
      </div>
    </Modal>
  );
}
