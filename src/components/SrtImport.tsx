import { useEffect, useRef, useState, useLayoutEffect, useMemo } from "react";
import { FileUp, ArrowLeft } from "lucide-react";
import { errorMessage, isTauriEnv } from "../lib/api";
import { composingText } from "../lib/documentInput";
import { alignSrt, decodeSrt, type Alignment } from "../lib/srt";
import type { Cue } from "../lib/subtitles";
import { formatTimecode } from "../lib/time";
import { markedBounds } from "../lib/transport";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import { Modal } from "./Modal";
import { ProofHeader, ProofLine, ProofPager, proofPageSize } from "./ProofReview";

const filters = ["全部", "准确", "需确认", "跳过"] as const;
const limit = 8 * 1024 * 1024;
const tooLarge = "请使用不超过 8 MB 的单集字幕。";

export function SrtImport({
  project,
  rows,
  close,
}: {
  project: Project;
  rows: Cue[];
  close: () => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState("");
  const [filename, setFilename] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Alignment[] | null>(null);
  const [checked, setChecked] = useState(new Set<number>());
  const [filter, setFilter] = useState<(typeof filters)[number]>("全部");
  const [page, setPage] = useState(0);
  const [excerpt, setExcerpt] = useState(false);
  const total = rows[rows.length - 1]?.end ?? 0;
  const [bounds] = useState(() => markedBounds(useWorkbenchStore.getState().marks, total));
  const episode = project.episodes.find((e) => e.id === project.active_episode_id);
  const rangeName =
    excerpt && bounds ? formatTimecode(bounds.startUs) + " – " + formatTimecode(bounds.endUs) : "整集";
  function outOfDate({ project: active, marks }: ReturnType<typeof useWorkbenchStore.getState>) {
    if (project !== active) return true;
    const now = markedBounds(marks, total);
    return !!(excerpt && bounds && (now?.startUs !== bounds.startUs || now?.endUs !== bounds.endUs));
  }
  const stale = useWorkbenchStore(outOfDate);
  const filtered = useMemo(
    () => preview?.filter((i) => filter === "全部" || i.state === filter) ?? [],
    [preview, filter],
  );
  const counts = useMemo(
    () => filters.map((f) => preview?.filter((i) => f === "全部" || i.state === f).length ?? 0),
    [preview],
  );
  const pages = Math.ceil(filtered.length / proofPageSize);
  const browser = !isTauriEnv();
  useLayoutEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  useLayoutEffect(() => {
    (preview ? list : field).current?.focus({ preventScroll: true });
  }, [preview]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [filter, page]);

  function selectSafe(items: Alignment[]) {
    setChecked(new Set(items.filter((i) => i.state === "准确").map((i) => i.index)));
  }
  function analyze(text: string) {
    if (!text.trim()) return setError("未找到字幕内容。");
    if (text.length > limit || (text.length > limit / 3 && new Blob([text]).size > limit))
      return setError(tooLarge);
    if (outOfDate(useWorkbenchStore.getState())) return;
    try {
      const items = alignSrt(text, rows, project.settings.fps, excerpt && bounds ? bounds : undefined);
      setError("");
      setPage(0);
      setFilter("全部");
      selectSafe(items);
      setPreview(items);
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  async function read(input: File) {
    const ticket = ++request.current;
    if (!/\.srt$/i.test(input.name)) return setError("请选择一个 .srt 文件。");
    if (input.size > limit) return setError(tooLarge);
    setBusy(true);
    setError("");
    try {
      const bytes = await input.arrayBuffer();
      if (ticket !== request.current) return;
      const text = decodeSrt(new Uint8Array(bytes));
      setSource(text);
      setFilename(input.name);
      analyze(text);
    } catch {
      if (ticket === request.current) setError("无法读取字幕，请另存为 UTF-8 或带 BOM 的 UTF-16。");
    } finally {
      if (ticket === request.current) setBusy(false);
    }
  }
  function apply() {
    const s = useWorkbenchStore.getState();
    const changes =
      preview?.flatMap((item) => (item.change && checked.has(item.index) ? [item.change] : [])) ?? [];
    if (!changes.length || composingText()) return;
    if (outOfDate(s) || !s.replaceDialogue(project.active_episode_id, changes)) {
      setError("工程已变化，请关闭并重新核对。");
      return;
    }
    s.showToast("success", "已回填 " + changes.length + " 镜台词，字幕开关已保留，可一次撤销。");
    close();
  }
  const message = stale ? "工程已变化，请关闭并重新核对。" : error;
  const detail = preview ? [filename || "粘贴的校对稿", rangeName] : [project.name, episode?.title];
  return (
    <Modal label="回填 SRT" close={close} className="proof-sheet">
      <ProofHeader
        title="回填 SRT"
        action="关闭回填"
        close={close}
        detail={detail.filter(Boolean).join("  /  ")}
      />
      {!preview ? (
        <>
          {bounds && (
            <div className="proof-clock">
              <div className="proof-tabs" role="group" aria-label="字幕时间基准">
                <button disabled={busy} aria-pressed={!excerpt} onClick={() => setExcerpt(false)}>
                  整集时间码
                </button>
                <button disabled={busy} aria-pressed={excerpt} onClick={() => setExcerpt(true)}>
                  按选段回填
                </button>
              </div>
              {excerpt && <time>{rangeName}</time>}
            </div>
          )}
          <p className="proof-tip">
            {excerpt
              ? "以选段入点为零。首尾若只截取部分画面，回填前需单独确认。"
              : "请核对集数和剪辑版本。按整集起止时间逐镜匹配，保留时长和字幕开关。"}
          </p>
          <input
            hidden
            type="file"
            ref={file}
            accept=".srt"
            aria-label="SRT 文件"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void read(f);
            }}
          />
          <button
            className="proof-upload"
            aria-label="选择 SRT 文件"
            disabled={busy}
            data-dragging={dragging || undefined}
            onClick={() => file.current?.click()}
            onDragOver={(e) => {
              if (!browser || busy || !e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDragging(false);
              if (!browser || busy) return;
              if (e.dataTransfer.files.length !== 1) return setError("每次请放入一份 .srt 文件。");
              void read(e.dataTransfer.files[0]);
            }}
          >
            <FileUp size={17} />
            <span>{busy ? "正在读取…" : "选择 SRT 文件"}</span>
            {!busy && <small>{browser ? "或拖到这里  ·  " : ""}最大 8 MB</small>}
          </button>
          <textarea
            ref={field}
            aria-label="粘贴 SRT"
            disabled={busy}
            spellCheck={false}
            placeholder={"也可以粘贴校对稿\n\n1\n00:00:00,000 --> 00:00:03,000\n第一句台词"}
            value={source}
            className="proof-paste"
            onChange={(e) => {
              setFilename("");
              setSource(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                (e.ctrlKey || e.metaKey) &&
                !e.nativeEvent.isComposing &&
                !composingText()
              ) {
                e.preventDefault();
                analyze(source);
              }
            }}
          />
          {message && <p role="alert">{message}</p>}
          <div className="proof-actions">
            <span className="proof-hint">UTF-8 或带 BOM 的 UTF-16</span>
            <button onClick={close} className="vd-button is-quiet">
              取消
            </button>
            <button
              className="vd-button is-primary"
              onClick={() => analyze(source)}
              disabled={busy || !source.trim() || stale}
            >
              预览对齐
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="proof-controls">
            <div className="proof-tabs" role="group" aria-label="按匹配情况筛选">
              {filters.map((f, i) => (
                <button
                  key={f}
                  aria-pressed={filter === f}
                  onClick={() => {
                    setPage(0);
                    setFilter(f);
                  }}
                >
                  {f} <span>{counts[i]}</span>
                </button>
              ))}
            </div>
            <div className="proof-scope">
              <button className="vd-button is-quiet" onClick={() => selectSafe(preview)}>
                只选准确
              </button>
              <button className="vd-button is-quiet" onClick={() => setChecked(new Set())}>
                全不选
              </button>
            </div>
          </div>
          <p className="proof-tip">仅预选时间准确且有改动的条目。筛选保留其他分类的勾选。</p>
          <div ref={list} tabIndex={0} role="region" aria-label="逐句对齐" className="proof-list">
            {!filtered.length && <p>此分类没有字幕</p>}
            {filtered.slice(page * proofPageSize, (page + 1) * proofPageSize).map((item) => {
              const { index, state, range, change } = item;
              return (
                <ProofLine
                  key={index}
                  row={item.row}
                  number={index + 1}
                  label={"回填第" + (index + 1) + "条"}
                  after={item.text}
                  stamp={
                    (excerpt ? "选段" : "校对稿") +
                    (range
                      ? " " +
                        formatTimecode(range.startMs * 1000) +
                        " – " +
                        formatTimecode(range.endMs * 1000)
                      : "")
                  }
                  status={state}
                  reason={item.reason}
                  checked={checked.has(index)}
                  select={
                    change
                      ? (on) =>
                          setChecked((prev) => {
                            const next = new Set(prev);
                            if (on) next.add(index);
                            else next.delete(index);
                            return next;
                          })
                      : undefined
                  }
                />
              );
            })}
          </div>
          {message && <p role="alert">{message}</p>}
          <div className="proof-actions">
            <button
              className="vd-button is-quiet"
              onClick={() => {
                setPreview(null);
                setError("");
              }}
            >
              <ArrowLeft size={14} />
              返回编辑
            </button>
            <ProofPager page={page} pages={pages} setPage={setPage} />
            <span className="proof-space" />
            <button className="vd-button is-quiet" onClick={close}>
              取消
            </button>
            <button className="vd-button is-primary" onClick={apply} disabled={!checked.size || stale}>
              回填所选 {checked.size} 镜
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
