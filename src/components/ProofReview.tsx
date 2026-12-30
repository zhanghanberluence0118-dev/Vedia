import { useId } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { formatTimecode } from "../lib/time";
import type { Cue } from "../lib/subtitles";
import "../styles/proof.css";

export const proofPageSize = 40;

export function ProofHeader({
  title,
  detail,
  close,
  action,
}: {
  title: string;
  detail: string;
  close: () => void;
  action: string;
}) {
  return (
    <div className="proof-heading">
      <h2>{title}</h2>
      <span title={detail}>{detail}</span>
      <button className="vd-icon" aria-label={action} onClick={close}>
        <X size={16} />
      </button>
    </div>
  );
}
export function ProofPager({
  page,
  pages,
  setPage,
}: {
  page: number;
  pages: number;
  setPage: (n: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="proof-pages">
      <button
        className="vd-icon"
        disabled={!page}
        onClick={() => setPage(page - 1)}
        aria-label="上一页"
        title="上一页"
      >
        <ChevronLeft size={16} />
      </button>
      <span>
        {page + 1} / {pages}
      </span>
      <button
        className="vd-icon"
        disabled={page + 1 >= pages}
        onClick={() => setPage(page + 1)}
        aria-label="下一页"
        title="下一页"
      >
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

// Limit highlighting to the changed phrase, preserving whole Unicode code
// points. Leave very long or malformed lines as plain selectable text.
function highlight(before: string, after: string) {
  if (!before || !after || before === after || before.length + after.length > 4096)
    return [before, after];
  const left = Array.from(before),
    right = Array.from(after);
  const length = Math.min(left.length, right.length);
  let start = 0,
    tail = 0;
  while (start < length && left[start] === right[start]) start++;
  while (tail < length - start && left[left.length - 1 - tail] === right[right.length - 1 - tail])
    tail++;
  const phrase = (value: string[]) => (
    <>
      {value.slice(0, start).join("")}
      <mark>{value.slice(start, value.length - tail).join("")}</mark>
      {value.slice(value.length - tail).join("")}
    </>
  );
  return [phrase(left), phrase(right)];
}

export function ProofLine({
  row,
  number,
  label,
  after,
  stamp,
  checked,
  select,
  status,
  reason,
}: {
  row?: Cue;
  number: number;
  label: string;
  after: string;
  stamp: string;
  checked: boolean;
  select?: (value: boolean) => void;
  status?: "准确" | "需确认" | "跳过";
  reason: string;
}) {
  const detail = useId();
  const before = row?.text ?? "";
  const [original, next] = highlight(before, after);
  return (
    <label className="proof-row" data-state={status} data-picked={checked || undefined}>
      <input
        type="checkbox"
        aria-label={label}
        aria-describedby={detail}
        checked={checked}
        disabled={!select}
        onChange={(e) => select?.(e.currentTarget.checked)}
      />
      <span className="proof-detail" id={detail}>
        <span className="proof-caption">
          <span>{String(number).padStart(2, "0")}</span>
          <strong title={row?.name}>{row?.name || "未匹配"}</strong>
          {status && <span className="proof-state">{status}</span>}
        </span>
        <span className="proof-reason">{reason}</span>
        <span className="proof-comparison">
          <span>
            <small>原文 {row && formatTimecode(row.start) + " – " + formatTimecode(row.end)}</small>
            <span data-selectable="">{before.trim() ? original : "—"}</span>
          </span>
          <span>
            <small>{stamp}</small>
            <span data-selectable="">{after.trim() ? next : status ? "—" : "（清空台词）"}</span>
          </span>
        </span>
      </span>
    </label>
  );
}
