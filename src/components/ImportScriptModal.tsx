import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorMessage, parseStoryboardScript } from "../lib/api";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { Episode, Scene } from "../types/vedia";
import { Modal } from "./Modal";

interface ImportScriptModalProps {
  open: boolean;
  onClose: () => void;
}

type Draft = { projectId: string; text: string } | undefined;

const sample = [
  "| 场次 | 镜头 | 画面描述 | 台词 |",
  "| --- | --- | --- | --- |",
  "| 站台 | 01 | 远景，雨中的站台 | 末班车还会来吗？ |",
  "| 站台 | 02 | 特写，她低头看表 | 还有两分钟。 |",
  "| 车厢 | 01 | 空座位上留着一个纸袋 | |",
].join("\n");

const rowHeight = 28;

// Show every parsed row, including empty fields and repeated scene names.
// Keep just the visible range plus a small buffer in the DOM.
function Preview({ scenes }: { scenes: Scene[] }) {
  const rows = useMemo(
    () =>
      scenes.flatMap((scene) =>
        scene.shots.map((shot) => [
          scene.title,
          shot.title,
          shot.picture_description,
          shot.dialogue_text,
        ]),
      ),
    [scenes],
  );
  const [start, setStart] = useState(0);
  const end = Math.min(rows.length, start + 22);
  const spacer = (n: number) =>
    n > 0 && (
      <tr aria-hidden="true" style={{ height: n * rowHeight }}>
        <td colSpan={4} />
      </tr>
    );
  return (
    <div
      aria-label="分镜预览"
      role="region"
      tabIndex={0}
      className="max-h-[min(168px,24dvh)] overflow-auto overscroll-contain rounded-lg border"
      onScroll={(e) => setStart(Math.max(0, Math.floor(e.currentTarget.scrollTop / rowHeight) - 6))}
    >
      <table className="w-full min-w-[292px] table-fixed text-left" aria-rowcount={rows.length + 1}>
        <colgroup>
          <col className="w-[21%]" />
          <col className="w-[16%]" />
          <col className="w-[31%]" />
          <col />
        </colgroup>
        <thead className="sticky top-0 bg-surface-800 text-slate-400">
          <tr className="h-7">
            {["场次", "镜头", "画面描述", "台词"].map((name) => (
              <th key={name} scope="col" className="px-1.5 font-medium sm:px-2.5">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spacer(start)}
          {rows.slice(start, end).map((row, i) => (
            <tr key={start + i} aria-rowindex={start + i + 2} className="h-7 border-t">
              {row.map((cell, j) => (
                <td key={j} className="truncate px-1.5 sm:px-2.5" title={cell}>
                  {cell || <span className="text-slate-500">—</span>}
                </td>
              ))}
            </tr>
          ))}
          {spacer(rows.length - end)}
        </tbody>
      </table>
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
  return open ? <ImportSheet draft={draft} setDraft={setDraft} close={onClose} /> : null;
}

function ImportSheet({
  draft,
  setDraft,
  close,
}: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  close: () => void;
}) {
  const [target] = useState(() => useStore.getState().project);
  const text = draft?.projectId === target.id ? draft.text : "";
  function setText(value: string) {
    setDraft(value ? { projectId: target.id, text: value } : undefined);
  }
  const episode = target.episodes.find((ep) => ep.id === target.active_episode_id);
  const stale = useStore((s) => s.project !== target);
  const busy = useStore((s) => !!s.busyLabel);
  const protect = useMemo(() => !!episode && hasDraft(episode), [episode]);
  const [append, setAppend] = useState(protect);
  const [confirmed, setConfirmed] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const [result, setResult] = useState({ source: "", scenes: [] as Scene[], error: "" });
  const count = result.scenes.reduce((n, scene) => n + scene.shots.length, 0);
  const pending = text !== result.source;

  useLayoutEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    if (!text) {
      setResult({ source: "", scenes: [], error: "" });
      return;
    }
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const scenes = await parseStoryboardScript(text);
        if (active)
          setResult({
            source: text,
            scenes,
            error: scenes.length ? "" : "还没有可导入的镜头，请检查表头和分隔符。",
          });
      } catch (e) {
        if (active) setResult({ source: text, scenes: [], error: errorMessage(e) });
      }
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [text]);

  const error = stale || !episode ? "工程已变化，请重新打开导入窗口。" : pending ? "" : result.error;
  const disabled = !!error || pending || !count || busy;
  function apply() {
    const state = useStore.getState();
    if (disabled || !episode || state.project !== target || state.busyLabel) return;
    if (!append && protect && !confirmed) {
      setConfirmed(true);
      return;
    }
    const previous = append ? episode.scenes : [];
    state.replaceEpisodeScenes([
      ...previous,
      ...result.scenes.map((scene, i) => ({ ...scene, number: previous.length + i + 1 })),
    ]);
    state.selectShot(result.scenes[0].shots[0].id);
    state.showToast("success", "已导入 " + result.scenes.length + " 场、" + count + " 镜 · 可撤销");
    setText("");
    close();
  }

  return (
    <Modal label="批量导分镜" close={close} className="w-[704px] text-sm">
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
        <div className="flex items-center gap-3">
          <h2 className="shrink-0">批量导入分镜表</h2>
          <span className="truncate text-slate-400" title={episode?.title}>
            {episode?.title}
          </span>
          <button type="button" className="vd-icon ml-auto" aria-label="关闭分镜导入" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <p id="script-formats" className="mt-2 mb-3 text-slate-400">
          粘贴表格、CSV 或 Markdown，每行一镜。也可以直接粘贴逐行台词。
        </p>
        <textarea
          ref={input}
          aria-label="分镜内容"
          aria-describedby="script-formats"
          spellCheck={false}
          wrap="off"
          rows={5}
          value={text}
          onChange={(e) => {
            setConfirmed(false);
            setText(e.target.value);
          }}
          placeholder={"场次\t镜头\t画面描述\t台词\n站台\t01\t站台夜雨\t车来了吗？"}
          className="block min-h-20 max-h-[38dvh] w-full resize-y border p-3 font-mono leading-5 [tab-size:8]"
        />
        <div className="flex min-h-10 items-center justify-between gap-3">
          <span
            role="status"
            aria-live="polite"
            className={error ? "text-rose-400" : "text-slate-300 tabular-nums"}
          >
            {error ||
              (pending
                ? "正在识别…"
                : count
                  ? "识别到 " + result.scenes.length + " 场 · " + count + " 镜"
                  : "按场次、镜头、画面描述、台词排列。")}
          </span>
          {!text && (
            <button
              type="button"
              className="vd-button is-quiet"
              onClick={() => {
                setText(sample);
                window.requestAnimationFrame(() => input.current?.select());
              }}
            >
              填入示例
            </button>
          )}
        </div>
        {!!count && !stale && <Preview key={result.scenes[0].id} scenes={result.scenes} />}
        {confirmed && (
          <p role="alert" className="mt-4 text-[color:var(--warning)]">
            替换将移除本集现有的镜头、批注和版本关联。原始素材会保留，可撤销。
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <label className="flex cursor-pointer items-center gap-1.5">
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
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="radio" name="import" checked={!append} onChange={() => setAppend(false)} />
              替换本集分镜
            </label>
          </div>
          <div className="ml-auto flex gap-2">
            <button type="button" onClick={close} className="vd-button">
              取消
            </button>
            <button
              type="submit"
              disabled={disabled}
              className={"vd-button " + (confirmed ? "is-danger" : "is-primary")}
              title="⌘ / Ctrl + Enter"
            >
              {confirmed ? "确认替换" : append ? "追加分镜" : "导入分镜"}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
