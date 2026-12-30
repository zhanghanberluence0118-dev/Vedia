import { ChevronLeft, ChevronRight, ChevronUp, ChevronDown, FolderOpen, Undo2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorMessage, isTauriEnv } from "../lib/api";
import { shotLength } from "../lib/cuts";
import { shortcutText } from "../lib/keys";
import { chooseLocalFiles } from "../lib/localFile";
import { formatTimecode } from "../lib/time";
import { parseScript, readScriptFile, type Storyboard, type ScriptMode } from "../lib/storyboard";
import "../styles/storyboard.css";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { Episode, Scene } from "../types/vedia";
import { Modal } from "./Modal";

interface ImportScriptModalProps {
  open: boolean;
  onClose: () => void;
}

interface Draft {
  serial: number;
  episode: string;
  mode: ScriptMode;
  text: string;
  file?: string;
}
interface PreviewState {
  source: Draft;
  table?: Storyboard;
  error?: string;
}

const sample = [
  "| 场次 | 镜头 | 画面描述 | 台词 |",
  "| --- | --- | --- | --- |",
  "| 站台 | 01 | 远景，雨中的站台 | 末班车还会来吗？ |",
  "| 站台 | 02 | 特写，她低头看表 | 还有两分钟。 |",
  "| 车厢 | 01 | 空座位上留着一个纸袋 | |",
].join("\n");

const rowHeight = 31;

// Show every parsed row, including empty fields and repeated scene names.
// Keep just the visible range plus a small buffer in the DOM.
function Preview({ scenes }: { scenes: Scene[] }) {
  const rows = useMemo(
    () =>
      scenes.flatMap((scene) =>
        scene.shots.map((shot) => ({
          scene: scene.title,
          shot,
        })),
      ),
    [scenes],
  );
  const [start, setStart] = useState(0);
  const [index, setIndex] = useState<number | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const selected = index === null ? null : rows[index];
  const previous = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    if (index !== null) {
      if (previous.current === null) back.current?.focus({ preventScroll: true });
      detail.current?.scrollTo(0, 0);
    } else if (previous.current !== null) {
      const y = previous.current * rowHeight;
      if (y < el.scrollTop || y + 2 * rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y;
      el.focus({ preventScroll: true });
    }
    previous.current = index;
  }, [index]);
  const end = Math.min(rows.length, start + 22);
  const spacer = (n: number) =>
    n > 0 && (
      <tr aria-hidden="true" style={{ height: n * rowHeight }}>
        <td colSpan={4} />
      </tr>
    );
  return (
    <div
      className="script-review"
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
        if (index === null) {
          if (e.key !== "Enter" || e.target !== viewport.current) return;
          setIndex(Math.min(rows.length - 1, Math.round(viewport.current.scrollTop / rowHeight)));
        } else if (e.key === "Escape") setIndex(null);
        else if (e.key === "ArrowUp" || e.key === "ArrowLeft") setIndex(Math.max(0, index - 1));
        else if (e.key === "ArrowDown" || e.key === "ArrowRight")
          setIndex(Math.min(rows.length - 1, index + 1));
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div
        ref={viewport}
        aria-label="分镜预览"
        role="region"
        tabIndex={0}
        hidden={index !== null}
        className="script-preview"
        onScroll={(e) => setStart(Math.max(0, Math.floor(e.currentTarget.scrollTop / rowHeight) - 6))}
      >
        <table className="w-full table-fixed text-left" aria-rowcount={rows.length + 1}>
          <colgroup>
            <col className="w-[21%]" />
            <col className="w-[16%]" />
            <col className="w-[31%]" />
            <col />
          </colgroup>
          <thead>
            <tr>
              {["场次", "镜头", "画面描述", "台词"].map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spacer(start)}
            {rows.slice(start, end).map(({ scene, shot }, i) => (
              <tr key={shot.id} aria-rowindex={start + i + 2} onClick={() => setIndex(start + i)}>
                {[scene, shot.title, shot.picture_description, shot.dialogue_text].map((cell, j) => (
                  <td key={j} className="truncate" title={cell}>
                    {j === 1 ? (
                      <button
                        type="button"
                        className="truncate"
                        tabIndex={-1}
                        aria-label={"核对第 " + (start + i + 1) + " 镜"}
                      >
                        {cell}
                      </button>
                    ) : (
                      cell || <span>—</span>
                    )}
                    {j === 3 && <ChevronRight size={13} aria-hidden />}
                  </td>
                ))}
              </tr>
            ))}
            {spacer(rows.length - end)}
          </tbody>
        </table>
      </div>
      {selected && index !== null && (
        <div role="region" aria-label="逐镜核对" className="script-detail">
          <div className="script-nav">
            <button
              ref={back}
              type="button"
              className="vd-button is-quiet"
              aria-label="返回分镜预览"
              onClick={() => setIndex(null)}
            >
              <ChevronLeft size={14} />
              返回
            </button>
            <span>
              {index + 1} / {rows.length}
            </span>
            <span>{formatTimecode(shotLength(selected.shot))}</span>
            <span>字幕{selected.shot.subtitle_enabled ? "开" : "关"}</span>
            <button
              type="button"
              className="vd-icon"
              aria-label="核对上一镜"
              disabled={index === 0}
              onClick={() => setIndex(index - 1)}
            >
              <ChevronUp size={14} />
            </button>
            <button
              type="button"
              className="vd-icon"
              aria-label="核对下一镜"
              disabled={index === rows.length - 1}
              onClick={() => setIndex(index + 1)}
            >
              <ChevronDown size={14} />
            </button>
          </div>
          <div ref={detail} aria-live="polite" className="script-lines" tabIndex={0} data-selectable>
            <strong>
              {selected.scene} · {selected.shot.title}
            </strong>
            <dl>
              <dt>画面</dt>
              <dd>{selected.shot.picture_description || "—"}</dd>
              <dt>台词</dt>
              <dd>{selected.shot.dialogue_text || "—"}</dd>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

function hasDraft(episode: Episode) {
  if (episode === useStore.getInitialState().project.episodes[0]) return false;
  return (
    episode.scenes.length > 1 ||
    episode.scenes.some(
      (scene) =>
        scene.shots.length > 1 ||
        scene.title !== "第 1 场" ||
        scene.shots.some(
          (shot) =>
            shot.title !== "镜头 1" ||
            shot.fallback_duration_us !== 3_000_000 ||
            !shot.subtitle_enabled ||
            shot.picture_description ||
            shot.dialogue_text ||
            shot.picture_takes.length ||
            shot.voice_takes.length ||
            shot.review_marks?.length,
        ),
    )
  );
}

export function ImportScriptModal({ open, onClose }: ImportScriptModalProps) {
  const [draft, setDraft] = useState<Draft>();
  const serial = useStore((s) => s.documentSerial);
  useEffect(() => setDraft(undefined), [serial]);
  if (!open) return null;
  return <ImportSheet draft={draft} setDraft={setDraft} close={onClose} />;
}

function ImportSheet({
  draft,
  setDraft,
  close,
}: {
  draft?: Draft;
  setDraft: (draft?: Draft) => void;
  close: () => void;
}) {
  const [target] = useState(() => {
    const { project, documentSerial } = useStore.getState();
    const empty: Draft = {
      serial: documentSerial,
      episode: project.active_episode_id,
      text: "",
      mode: "auto",
    };
    return { project, empty };
  });
  const { project, empty } = target;
  const source = draft?.serial === empty.serial && draft.episode === empty.episode ? draft : empty;
  const { text, mode } = source;
  const episode = project.episodes.find((ep) => ep.id === empty.episode);
  const stale = useStore((s) => s.project !== project || s.documentSerial !== empty.serial);
  const busy = useStore((s) => !!s.busyLabel);
  const protect = useMemo(() => !!episode && hasDraft(episode), [episode]);
  const [append, setAppend] = useState(protect);
  const [confirmed, setConfirmed] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState<PreviewState>();
  const [previous, setPrevious] = useState<Draft>();
  const [loading, setLoading] = useState(false);
  const [over, setOver] = useState(false);
  const [fileError, setFileError] = useState("");
  const picker = useRef<AbortController | null>(null);
  const pending = !!text && result?.source !== source;
  const table = !stale && !pending && text ? result?.table : undefined;
  const error =
    stale || !episode
      ? "工程已变化，请重新打开导入窗口。"
      : fileError || (text && !pending ? result?.error : "");
  const disabled = !table || !!error || busy || loading;

  useLayoutEffect(() => {
    input.current?.focus();
    return () => picker.current?.abort();
  }, []);
  useEffect(() => {
    if (!pending) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const table = await parseScript(source.text, source.mode);
        if (active) setResult({ source, table });
      } catch (e) {
        if (active) setResult({ source, error: errorMessage(e) });
      }
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [pending, source]);

  function change(next: Draft) {
    setConfirmed(false);
    setPrevious(undefined);
    setFileError("");
    setDraft(next);
  }

  async function openFile(dropped?: File[]) {
    if (picker.current || stale || busy) return;
    const request = new AbortController();
    const { signal } = request;
    picker.current = request;
    setOver(false);
    setLoading(true);
    setConfirmed(false);
    setFileError("");
    try {
      const files = dropped ?? (await chooseLocalFiles(".csv,.tsv,.txt,.md,.markdown", false, signal));
      if (!files.length || signal.aborted) return;
      if (files.length !== 1) throw new Error("请一次打开一份分镜表。");
      const file = files[0];
      const text = await readScriptFile(file);
      if (signal.aborted) return;
      const table = await parseScript(text, mode);
      if (
        signal.aborted ||
        useStore.getState().project !== project ||
        useStore.getState().documentSerial !== empty.serial
      )
        return;
      const next = { ...empty, mode, text, file: file.name };
      setPrevious(source.text ? source : undefined);
      setDraft(next);
      setResult({ source: next, table });
      input.current?.scrollTo(0, 0);
    } catch (e) {
      if (!signal.aborted) setFileError(errorMessage(e));
    } finally {
      if (!signal.aborted) {
        setLoading(false);
        picker.current = null;
      }
    }
  }

  function apply() {
    const state = useStore.getState();
    if (
      disabled ||
      !table ||
      !episode ||
      state.project !== project ||
      state.documentSerial !== empty.serial ||
      state.busyLabel ||
      picker.current
    )
      return;
    if (!append && protect && !confirmed) {
      setConfirmed(true);
      return;
    }
    const before = append ? episode.scenes : [];
    state.replaceEpisodeScenes([
      ...before,
      ...table.scenes.map((scene, i) => ({ ...scene, number: before.length + i + 1 })),
    ]);
    state.selectShot(table.scenes[0].shots[0].id);
    state.showToast(
      "success",
      "已导入 " + table.scenes.length + " 场、" + table.count + " 镜 · 可撤销",
    );
    setDraft(undefined);
    close();
  }

  return (
    <Modal label="批量导分镜" close={close} className="script-sheet">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
          e.preventDefault();
          if (!e.repeat) apply();
        }}
      >
        <header>
          <h2>导入分镜表</h2>
          <span title={episode?.title}>{episode?.title}</span>
          <button type="button" className="vd-icon" aria-label="关闭分镜导入" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <div className="script-body">
          <div className="script-tools">
            <select
              aria-label="分镜识别方式"
              value={mode}
              disabled={loading}
              onChange={(e) => change({ ...source, mode: e.target.value as ScriptMode })}
            >
              <option value="auto">自动识别</option>
              <option value="dialogue">每行台词</option>
            </select>
            {source.file && <span title={source.file}>{source.file}</span>}
            {!text && (
              <button
                type="button"
                disabled={loading}
                className="vd-button is-quiet"
                onClick={() => {
                  change({ ...empty, text: sample });
                  window.requestAnimationFrame(() => input.current?.focus());
                }}
              >
                填入示例
              </button>
            )}
            {previous && (
              <button
                type="button"
                className="vd-icon"
                title="撤销载入"
                aria-label="撤销载入"
                disabled={loading}
                onClick={() => change(previous)}
              >
                <Undo2 size={15} />
              </button>
            )}
            <button
              type="button"
              className="vd-button"
              disabled={busy || stale || loading}
              onClick={() => void openFile()}
            >
              <FolderOpen size={15} />
              打开文件
            </button>
          </div>
          <textarea
            ref={input}
            aria-label="分镜内容"
            aria-describedby="script-formats"
            spellCheck={false}
            wrap="off"
            rows={5}
            value={text}
            readOnly={loading}
            onChange={(e) => change({ ...empty, mode, text: e.target.value })}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              if (!e.dataTransfer.files.length) return;
              e.preventDefault();
              setOver(false);
              void openFile(Array.from(e.dataTransfer.files));
            }}
            className={over ? "drop-target" : ""}
            placeholder={
              mode === "auto"
                ? "场次\t镜头\t画面描述\t\t台词\n站台\t01\t雨中的站台\t\t车还会来吗？"
                : "末班车还会来吗？\n还有两分钟。"
            }
          />
          <p id="script-formats">
            {mode === "auto"
              ? isTauriEnv()
                ? "粘贴表格或台词，也可以打开 CSV、TSV、Markdown 或 TXT 文件。"
                : "在上方粘贴表格或台词，也可拖入 CSV、TSV、Markdown 或 TXT 文件。"
              : "每个非空行生成一个镜头，保留标点和井号。"}
          </p>
          <div className="script-total">
            <div role="status" aria-live="polite" className={error ? "is-error" : ""}>
              {error ||
                (loading ? (
                  "正在打开…"
                ) : pending ? (
                  "正在识别…"
                ) : table ? (
                  <>
                    {table.scenes.length} 场 · {table.count} 镜{" "}
                    <span>{formatTimecode(table.duration)}</span>
                  </>
                ) : (
                  "分镜预览"
                ))}
            </div>
            {fileError && !stale && (
              <button type="button" className="vd-button is-quiet" onClick={() => setFileError("")}>
                知道了
              </button>
            )}
          </div>
          {table && !fileError ? (
            <Preview key={table.scenes[0].id} scenes={table.scenes} />
          ) : (
            <div aria-hidden className="script-blank">
              {error
                ? fileError && text
                  ? "原文已保留"
                  : "检查原文后会自动更新"
                : pending || loading
                  ? ""
                  : "输入后在这里核对场次、镜头、画面和台词"}
            </div>
          )}
          {!!table?.notices.length && !fileError && (
            <p className="script-notices">{table.notices.join(" ")}</p>
          )}
        </div>
        <footer>
          {confirmed && (
            <p role="alert">替换将移除本集现有的镜头、批注和版本关联。原始素材会保留，可撤销。</p>
          )}
          <div className="script-choice">
            <label>
              <input
                type="radio"
                name="import"
                checked={append}
                onChange={() => {
                  setAppend(true);
                  setConfirmed(false);
                }}
              />
              追加到本集
            </label>
            <label>
              <input type="radio" name="import" checked={!append} onChange={() => setAppend(false)} />
              替换本集分镜
            </label>
          </div>
          <div className="script-actions">
            <button type="button" onClick={close} className="vd-button">
              取消
            </button>
            <button
              type="submit"
              disabled={disabled}
              className={"vd-button " + (confirmed ? "is-danger" : "is-primary")}
              title={shortcutText("⌘Enter")}
            >
              {confirmed ? "确认替换" : append ? "追加分镜" : "导入分镜"}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
