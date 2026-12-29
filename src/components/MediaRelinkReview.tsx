import { useState } from "react";
import { ArrowDown, ChevronRight, TriangleAlert } from "lucide-react";
import type { LinkRow } from "../lib/mediaManager";
import { MediaCover, MediaMonitor, dimensions } from "./MediaMonitor";

function available(row: LinkRow) {
  return Boolean(row.candidate && !row.issue);
}

export function MediaRelinkReview({
  rows,
  update,
  close,
  apply,
  busy,
  desktop,
}: {
  rows: LinkRow[];
  update: (rows: LinkRow[]) => void;
  close: () => void;
  apply: () => void;
  busy: boolean;
  desktop: boolean;
}) {
  const [issues, setIssues] = useState(false);
  const [selected, setSelected] = useState("");
  const selectedRows = rows.filter((r) => r.selected && available(r));
  const problems = rows.filter((r) => !available(r));
  const visible = issues ? problems : rows;
  const current =
    visible.find((r) => r.original.id === selected) ?? visible.find(available) ?? visible[0];
  const all = selectedRows.length === rows.length - problems.length;
  return (
    <>
      <div className="media-tools">
        <h3>
          重连预检{" "}
          <span>
            已选 {selectedRows.length} / {rows.length}
          </span>
        </h3>
        {!!problems.length && (
          <button
            className="vd-button is-quiet"
            aria-pressed={issues}
            onClick={() => setIssues(!issues)}
          >
            {issues ? "查看全部" : problems.length + " 项需处理"}
          </button>
        )}
        <button
          className="vd-button"
          disabled={busy || problems.length === rows.length || issues}
          onClick={() => update(rows.map((row) => ({ ...row, selected: available(row) && !all })))}
        >
          {all ? "取消全选" : "选择可用项"}
        </button>
      </div>
      <div className="media-split">
        <div className="media-list" role="list" aria-label="重连候选">
          {visible.map((row) => (
            <div
              role="listitem"
              className="media-link-row"
              key={row.original.id}
              data-current={current === row || undefined}
            >
              <label>
                <input
                  type="checkbox"
                  aria-label={"重连 " + row.original.file_name}
                  checked={row.selected}
                  disabled={busy || !available(row)}
                  onChange={() =>
                    update(rows.map((r) => (r === row ? { ...r, selected: !r.selected } : r)))
                  }
                />
              </label>
              <button
                type="button"
                onClick={() => setSelected(row.original.id)}
                aria-pressed={current === row}
                aria-label={"查看重连候选 " + row.original.file_name}
              >
                <MediaCover asset={row.candidate ?? row.original} offline={!row.candidate} />
                <span className="media-name">
                  <strong title={row.original.file_name}>{row.original.file_name}</strong>
                  {row.issue ? (
                    <span className="media-warning" title={row.issue}>
                      {row.issue}
                    </span>
                  ) : (
                    <span title={row.path}>{row.candidate?.file_name}</span>
                  )}
                </span>
                {row.issue ? (
                  <TriangleAlert size={14} className="media-warning" />
                ) : (
                  <ChevronRight size={14} />
                )}
              </button>
            </div>
          ))}
        </div>
        {current && (
          <div className="media-detail" key={current.original.id}>
            {current.candidate ? (
              <MediaMonitor asset={current.candidate} />
            ) : (
              <div className="media-monitor">
                <div className="media-detached">
                  <TriangleAlert size={22} />
                  需要重新指定
                </div>
              </div>
            )}
            <div className="media-link-info">
              <span>原片 · {dimensions(current.original)}</span>
              <p data-selectable>
                {desktop ? current.original.source_path : current.original.file_name}
              </p>
              <ArrowDown size={15} />
              <span>候选{current.candidate && " · " + dimensions(current.candidate)}</span>
              {current.path && <p data-selectable>{current.path}</p>}
              {current.issue ? (
                <p className="media-warning" aria-label="重连问题">
                  {current.issue}
                </p>
              ) : current.candidate &&
                (current.candidate.width !== current.original.width ||
                  current.candidate.height !== current.original.height) ? (
                <p className="media-warning">候选的画面尺寸不同，请核对构图。</p>
              ) : null}
            </div>
          </div>
        )}
      </div>
      <footer className="media-footer">
        <span>保留剪点和评分，更新所有分集、候选和方案。请核对同名文件。</span>
        <div>
          <button className="vd-button" disabled={busy} onClick={close}>
            返回素材列表
          </button>
          <button
            className="vd-button is-primary"
            disabled={busy || !selectedRows.length}
            onClick={apply}
          >
            确认重连 {selectedRows.length} 项
          </button>
        </div>
      </footer>
    </>
  );
}
