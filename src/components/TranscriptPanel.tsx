import { ArrowLeft, ChevronUp, ChevronDown, LocateFixed, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cue, filters, matches, replacements, type Cue, type CueFilter } from "../lib/subtitles";
import { formatTimecode } from "../lib/time";
import { shotAt } from "../lib/timeline";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import { SrtImport } from "./SrtImport";
import type { Project } from "../types/vedia";

const action =
  "px-2 py-1 rounded text-slate-300 bg-surface-800 hover:bg-surface-700 disabled:opacity-40";
const input =
  "w-full min-w-0 bg-surface-950 rounded px-2 py-1.5 outline-none border border-surface-700 focus:border-indigo-400";
const rule = "启用字幕后检查空白、每秒超过 8 字、单行超过 16 字或超过两行。按非空白字符估算。";

export function TranscriptPanel({ close }: { close: () => void }) {
  const project = useWorkbenchStore((s) => s.project);
  return (
    <EpisodeEditor key={project.id + ":" + project.active_episode_id} project={project} close={close} />
  );
}

function EpisodeEditor({ project, close }: { project: Project; close: () => void }) {
  const shots = useMemo(() => assembleEpisode(project), [project]);
  const rows = useMemo(() => shots.map(cue), [shots]);
  // Subscribe to cue changes, not to every playback frame.
  const index = useWorkbenchStore((s) => shotAt(shots, s.playheadUs));
  const current = rows[index];
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CueFilter>("全部");
  const [follow, setFollow] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [importing, setImporting] = useState<{ project: Project; rows: Cue[] } | null>(null);
  const [showReplace, setShowReplace] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [preview, setPreview] = useState<{
    project: Project;
    changes: ReturnType<typeof replacements>;
  } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const visible = useMemo(
    () => rows.filter((row) => matches(row, query, filter)),
    [rows, query, filter],
  );
  // Keep a focused field mounted even as a correction removes its last match.
  const pinned = editing && rows.find((r) => r.id === editing);
  const displayed =
    pinned && !visible.includes(pinned)
      ? [...visible, pinned].sort((a, b) => a.index - b.index)
      : visible;
  const changes = useMemo(
    () => replacements(visible, query, replacement),
    [visible, query, replacement],
  );
  const { setIsPlaying, updateShotText, selectShot } = useWorkbenchStore.getState();

  function reveal(i: number, focus = false) {
    const el = list.current?.querySelector<HTMLElement>(`[data-cue="${i}"]`);
    el?.scrollIntoView({ block: "nearest" });
    if (focus) el?.querySelector("textarea")?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (follow && !editing) reveal(index);
  }, [index, follow, editing]);

  function jump(row: Cue) {
    setIsPlaying(false);
    selectShot(row.id, true);
    reveal(row.index);
  }
  function navigate(direction: 1 | -1, focus = false) {
    const options = direction === 1 ? visible : [...visible].reverse();
    const row = options.find((r) => direction * (r.index - index) > 0) ?? options[0];
    if (!row) return;
    jump(row);
    if (focus) reveal(row.index, true);
  }

  function locate() {
    setQuery("");
    setFilter("全部");
    setEditing(null);
    setFollow(true);
    if (!current) return;
    selectShot(current.id, false);
    requestAnimationFrame(() => reveal(index));
  }

  return (
    <aside
      aria-label="字幕校对"
      className="w-80 flex flex-col shrink-0 min-h-0 text-xs bg-surface-900 border-l border-surface-700"
    >
      <div className="space-y-2 px-3 py-2.5 border-b border-surface-700">
        <div className="flex items-center gap-2">
          <button aria-label="返回版本池" className="text-slate-400 hover:text-white" onClick={close}>
            <ArrowLeft size={16} />
          </button>
          <h2 className="font-semibold mr-auto">字幕校对</h2>
          <button
            className={action}
            disabled={!rows.length}
            onClick={() => {
              setIsPlaying(false);
              setImporting({ project, rows });
            }}
          >
            回填 SRT
          </button>
          <button
            title={rule}
            className="text-amber-300 hover:underline"
            onClick={() => {
              setFilter("待校对");
              setQuery("");
            }}
          >
            待校对 {rows.filter((row) => row.warnings.length).length}
          </button>
        </div>
        <div className="flex gap-1 items-center">
          <div className="relative flex-1">
            <Search className="absolute left-2 top-2 text-slate-500" size={13} />
            <input
              aria-label="查找台词"
              placeholder="查找台词"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={input + " pl-7 pr-6"}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  navigate(e.shiftKey ? -1 : 1);
                }
                if (e.key === "Escape") setQuery("");
              }}
            />
            {query && (
              <button
                aria-label="清除查找"
                onClick={() => setQuery("")}
                className="absolute right-1.5 top-2 text-slate-400"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            disabled={!visible.length}
            title="上一条 · Shift+Enter"
            aria-label="上一条字幕"
            onClick={() => navigate(-1)}
            className={action}
          >
            <ChevronUp size={13} />
          </button>
          <button
            disabled={!visible.length}
            title="下一条 · Enter"
            aria-label="下一条字幕"
            onClick={() => navigate(1)}
            className={action}
          >
            <ChevronDown size={13} />
          </button>
          <button
            className={action}
            aria-expanded={showReplace}
            onClick={() => setShowReplace(!showReplace)}
          >
            替换
          </button>
        </div>
        {showReplace && (
          <div className="flex gap-2">
            <input
              aria-label="替换为"
              className={input}
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              placeholder="替换为，留空即删除"
            />
            <button
              disabled={!changes.length}
              className={action + " shrink-0"}
              onClick={() => {
                setIsPlaying(false);
                setPreview({ project, changes });
              }}
            >
              预览替换
            </button>
          </div>
        )}
        <div className="flex items-center gap-1">
          <select
            aria-label="筛选字幕"
            value={filter}
            onChange={(e) => setFilter(e.target.value as CueFilter)}
            className="bg-surface-800 rounded p-1"
          >
            {filters.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <span className="text-slate-400 tabular-nums mr-auto">
            {visible.length}/{rows.length} 镜
          </span>
          <button
            aria-pressed={follow}
            className={follow ? "text-indigo-300" : "text-slate-500"}
            onClick={() => setFollow(!follow)}
          >
            跟随播放
          </button>
          <button
            title="回到当前镜头，清除筛选"
            aria-label="回到当前镜头"
            className="p-1 text-slate-300 hover:text-white"
            onClick={locate}
          >
            <LocateFixed size={15} />
          </button>
        </div>
      </div>
      <div ref={list} className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2">
        {!displayed.length && (
          <div className="text-center text-slate-400 py-6 space-y-2">
            <p>{rows.length ? "没有符合条件的台词" : "当前集还没有镜头"}</p>
            {!!rows.length && (
              <button onClick={locate} className={action}>
                清除筛选
              </button>
            )}
          </div>
        )}
        {displayed.map((row) => (
          <article
            key={row.id}
            data-cue={row.index}
            aria-current={index === row.index}
            className={`rounded-lg border p-2 space-y-1.5 ${row.index === index ? "border-indigo-400 bg-indigo-500/10" : "border-surface-700 bg-surface-950/40"}`}
          >
            <div className="flex items-center gap-2">
              <button
                className="text-left truncate flex-1 hover:text-indigo-300"
                onClick={() => jump(row)}
                title={row.name}
              >
                <span className="text-indigo-300 font-mono mr-2">{formatTimecode(row.start)}</span>
                {row.name}
              </button>
              <label
                className={`flex items-center gap-1 text-[11px] ${row.enabled ? "text-slate-300" : "text-slate-500"}`}
              >
                <input
                  type="checkbox"
                  aria-label={`第${row.index + 1}镜字幕开关`}
                  checked={row.enabled}
                  className="accent-indigo-400"
                  onChange={(e) => updateShotText(row.id, { subtitle_enabled: e.target.checked })}
                />
                字幕
              </label>
            </div>
            <textarea
              rows={2}
              aria-label={`第${row.index + 1}镜台词`}
              className={input + " block resize-y leading-relaxed text-[13px]"}
              value={row.text}
              placeholder="输入台词…"
              onFocus={() => {
                setEditing(row.id);
                setIsPlaying(false);
                selectShot(row.id, index !== row.index);
              }}
              onBlur={() => setEditing(null)}
              onChange={(e) => updateShotText(row.id, { dialogue_text: e.target.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Escape") e.currentTarget.blur();
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  navigate(e.shiftKey ? -1 : 1, true);
                }
              }}
            />
            <div className="flex gap-x-2 gap-y-0.5 items-center flex-wrap text-[10px] text-slate-400 tabular-nums">
              <span>
                {((row.end - row.start) / 1e6).toFixed(2)} 秒 · {row.count} 字 · {row.cps.toFixed(1)}{" "}
                字/秒
              </span>
              {!row.enabled && <span>已关闭</span>}
              {row.warnings.map((w) => (
                <span className="text-amber-300" key={w} title={rule}>
                  {w}
                </span>
              ))}
            </div>
          </article>
        ))}
      </div>
      <p className="px-3 py-1.5 text-[10px] text-slate-400 border-t border-surface-700">
        Ctrl / ⌘ + Enter 编辑下一条 · 加 Shift 回上一条
      </p>
      {importing && <SrtImport {...importing} close={() => setImporting(null)} />}
      {preview && <ReplacePreview {...preview} close={() => setPreview(null)} />}
    </aside>
  );
}

function ReplacePreview({
  project,
  changes,
  close,
}: {
  project: Project;
  changes: ReturnType<typeof replacements>;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const total = changes.reduce((n, c) => n + c.count, 0);
  function apply() {
    const s = useWorkbenchStore.getState();
    if (s.project !== project || !s.replaceDialogue(project.active_episode_id, changes)) {
      setError("工程已变化，请关闭并重新预览。");
      return;
    }
    s.showToast("success", `已替换 ${changes.length} 镜的 ${total} 处台词，可一次撤销。`);
    close();
  }
  return (
    <dialog
      ref={ref}
      aria-label="预览替换"
      onCancel={close}
      className="w-[560px] bg-surface-900 text-slate-200 border border-surface-700 rounded-xl backdrop:bg-black/70 p-4 text-xs"
    >
      <h3 className="text-sm font-semibold">
        替换预览 · {changes.length} 镜 / {total} 处
      </h3>
      <p className="mt-1.5 text-slate-400">仅替换筛选结果中的原文，保留字幕开关。可一次撤销。</p>
      <div className="my-3 max-h-[55vh] overflow-y-auto divide-y divide-surface-700">
        {changes.map(({ row, before, after }) => (
          <div key={row.id} className="py-2 space-y-1">
            <div className="truncate text-slate-400">
              {formatTimecode(row.start)} · {row.name} · {row.enabled ? "字幕开" : "字幕关"}
            </div>
            <div className="whitespace-pre-wrap break-words text-slate-400">{before}</div>
            <div className="whitespace-pre-wrap break-words text-emerald-300">
              {after.trim() ? after : "（清空台词）"}
            </div>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-rose-300">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button className={action} onClick={close}>
          取消
        </button>
        <button
          className="rounded bg-indigo-600 disabled:opacity-40 px-3 py-1.5"
          disabled={!!error}
          onClick={apply}
        >
          确认替换
        </button>
      </div>
    </dialog>
  );
}
