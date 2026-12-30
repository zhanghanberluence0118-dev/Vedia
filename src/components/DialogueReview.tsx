import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { composingText } from "../lib/documentInput";
import type { DialoguePreview } from "../lib/subtitles";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import { Modal } from "./Modal";
import { ProofHeader, ProofLine, ProofPager, proofPageSize } from "./ProofReview";

export interface DialoguePlan {
  project: Project;
  mode: "replace" | "wrap";
  changes: DialoguePreview[];
}

export function DialogueReview({
  project,
  mode,
  changes,
  close,
}: DialoguePlan & { close: () => void }) {
  const name = mode === "replace" ? "替换" : "断行";
  const [picked, setPicked] = useState(() => new Set(changes.map((change) => change.id)));
  const [page, setPage] = useState(0);
  const [error, setError] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const stale = store((s) => s.project !== project);
  const busy = store((s) => !!s.busyLabel);
  const selected = useMemo(() => changes.filter((change) => picked.has(change.id)), [changes, picked]);
  const occurrences = selected.reduce((sum, row) => sum + row.count, 0);
  const summary = selected.length + " 镜 / " + occurrences + " 处";
  const at = page * proofPageSize;
  useLayoutEffect(() => {
    list.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [page]);
  function apply() {
    const s = store.getState();
    if (!selected.length || s.busyLabel || composingText()) return;
    if (s.project !== project || !s.replaceDialogue(project.active_episode_id, selected)) {
      setError(true);
      return;
    }
    close();
    s.showToast("success", "已" + name + " " + summary + "，可一次撤销。");
  }
  return (
    <Modal className="proof-sheet" label={"预览" + name} close={close}>
      <ProofHeader title={"预览" + name} detail={project.name} action="关闭预览" close={close} />
      <div className="proof-controls">
        <span role="status">已选 {summary}</span>
        <div className="proof-scope">
          <button
            className="vd-button is-quiet"
            disabled={picked.size === changes.length}
            onClick={() => setPicked(new Set(changes.map((change) => change.id)))}
          >
            全选
          </button>
          <button
            className="vd-button is-quiet"
            disabled={!picked.size}
            onClick={() => setPicked(new Set())}
          >
            全不选
          </button>
        </div>
      </div>
      <p className="proof-tip">
        {mode === "replace"
          ? "仅修改勾选的台词，保留字幕开关。清空台词后，字幕将不再显示。"
          : "在词语或标点处插入换行。每行至多 16 字，原有换行、时间和字幕开关都保留。"}
      </p>
      <div
        className="proof-list"
        tabIndex={0}
        ref={list}
        role="region"
        aria-label={"逐镜" + name + "对照"}
      >
        {changes.slice(at, at + proofPageSize).map(({ id, row, count, after }) => (
          <ProofLine
            key={id}
            row={row}
            label={name + "第" + (row.index + 1) + "镜"}
            number={row.index + 1}
            reason={
              mode === "replace"
                ? count +
                  " 处" +
                  (row.enabled ? "" : " · 字幕已关闭") +
                  (after.trim() ? "" : " · 将清空台词")
                : "单行过长 · " + row.count + " 字"
            }
            stamp={name + "后"}
            after={after}
            checked={picked.has(id)}
            select={(on) =>
              setPicked((prev) => {
                const next = new Set(prev);
                if (on) next.add(id);
                else next.delete(id);
                return next;
              })
            }
          />
        ))}
      </div>
      {(stale || error) && <p role="alert">工程已变化，请关闭并重新核对。</p>}
      <div className="proof-actions">
        <ProofPager page={page} pages={Math.ceil(changes.length / proofPageSize)} setPage={setPage} />
        <span className="proof-space" />
        <button className="vd-button is-quiet" onClick={close}>
          取消
        </button>
        <button
          className="vd-button is-primary"
          disabled={!picked.size || stale || error || busy}
          onClick={apply}
        >
          确认{name}
        </button>
      </div>
    </Modal>
  );
}
