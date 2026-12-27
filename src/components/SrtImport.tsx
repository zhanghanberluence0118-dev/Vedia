import { useEffect, useRef, useState } from "react";
import { FileUp, X } from "lucide-react";
import { alignSrt, decodeSrt, type Alignment } from "../lib/srt";
import type { Cue } from "../lib/subtitles";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";

const button = "rounded bg-surface-800 hover:bg-surface-700 px-2 py-1.5 disabled:opacity-40";
const primary = "rounded bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 font-medium disabled:opacity-40";
const pageSize = 40;
const filters = ["全部", "准确", "需确认", "跳过"] as const;
const limit = 8 * 1024 * 1024;

export function SrtImport({
  project,
  rows,
  close,
}: {
  project: Project;
  rows: Cue[];
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState("");
  const [filename, setFilename] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Alignment[] | null>(null);
  const [checked, setChecked] = useState(new Set<number>());
  const [filter, setFilter] = useState<(typeof filters)[number]>("全部");
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const stale = useWorkbenchStore((s) => s.project !== project);
  const filtered = preview?.filter((row) => filter === "全部" || row.state === filter) ?? [];
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [filter, page]);

  function selectSafe(items: Alignment[]) {
    setChecked(new Set(items.filter((item) => item.state === "准确").map((item) => item.index)));
  }
  function analyze(text: string) {
    if (!text.trim()) {
      setError("未找到字幕内容。");
      return;
    }
    if (text.length > limit) {
      setError("请使用不超过 8 MB 的单集字幕。");
      return;
    }
    const result = alignSrt(text, rows, project.settings.fps);
    setError("");
    setPage(0);
    setFilter("全部");
    selectSafe(result);
    setPreview(result);
  }
  async function read(input: File) {
    if (!/\.srt$/i.test(input.name)) {
      setError("请选择一个 .srt 文件。");
      return;
    }
    if (input.size > limit) {
      setError("请使用不超过 8 MB 的单集字幕。");
      return;
    }
    setBusy(true);
    try {
      const text = decodeSrt(new Uint8Array(await input.arrayBuffer()));
      setSource(text);
      setFilename(input.name);
      analyze(text);
    } catch {
      setError("无法读取字幕，请另存为 UTF-8 或带 BOM 的 UTF-16。");
    } finally {
      setBusy(false);
    }
  }

  function apply() {
    const s = useWorkbenchStore.getState();
    const changes =
      preview?.flatMap((item) => (item.change && checked.has(item.index) ? [item.change] : [])) ?? [];
    if (!changes.length) return;
    if (project !== s.project || !s.replaceDialogue(project.active_episode_id, changes)) {
      setError("工程已变化，请关闭并重新核对。");
      return;
    }
    s.showToast("success", `已回填 ${changes.length} 镜台词，字幕开关已保留，可一次撤销。`);
    close();
  }
  return (
    <dialog
      ref={ref}
      onCancel={close}
      aria-label="回填 SRT"
      className="w-[720px] rounded-xl border border-surface-700 bg-surface-900 text-slate-200 text-xs backdrop:bg-black/70 shadow-xl p-4"
    >
      <div className="flex gap-3 items-center">
        <h3 className="font-semibold text-sm shrink-0">回填 SRT</h3>
        <span className="truncate flex-1 text-slate-400">
          {filename || (preview ? "粘贴的校对稿" : "本地读取 · 单集")}
        </span>
        <button aria-label="关闭回填" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <p className="mt-2 leading-relaxed text-slate-400">
        请核对集数与剪辑版本。按完整时间线的起止时间匹配，每镜一条。只修改台词，保留时间和字幕开关。
      </p>
      {!preview ? (
        <>
          <input
            hidden
            ref={file}
            type="file"
            aria-label="SRT 文件"
            accept=".srt"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void read(f);
            }}
          />
          <button
            className={button + " flex items-center gap-1 mt-3"}
            onClick={() => file.current?.click()}
            disabled={busy}
          >
            <FileUp size={14} />
            {busy ? "正在读取…" : "选择 SRT 文件"}
          </button>
          <textarea
            rows={10}
            aria-label="粘贴 SRT"
            disabled={busy}
            placeholder={"或粘贴校对稿\n\n1\n00:00:00,000 --> 00:00:03,000\n第一句台词"}
            value={source}
            className="block mt-3 w-full max-h-[48vh] rounded bg-surface-950 p-3 border border-surface-700 focus:border-indigo-400 leading-relaxed outline-none font-mono"
            onChange={(e) => {
              setFilename("");
              setSource(e.target.value);
              setError("");
            }}
          />
          <div className="flex gap-2 mt-3 items-center">
            <span className="text-slate-400 mr-auto">UTF-8 或带 BOM 的 UTF-16 · 最大 8 MB</span>
            <button onClick={close} className={button}>
              取消
            </button>
            <button
              className={primary}
              onClick={() => analyze(source)}
              disabled={busy || !source.trim() || stale}
            >
              预览对齐
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="flex gap-1 items-center mt-3 mb-2">
            {filters.map((f) => (
              <button
                key={f}
                className={filter === f ? primary : button}
                aria-pressed={filter === f}
                onClick={() => {
                  setPage(0);
                  setFilter(f);
                }}
              >
                {f} {f === "全部" ? preview.length : preview.filter((item) => item.state === f).length}
              </button>
            ))}
            <button className={button + " ml-auto"} onClick={() => selectSafe(preview)}>
              只选准确
            </button>
            <button className={button} onClick={() => setChecked(new Set())}>
              全不选
            </button>
          </div>
          <p className="text-slate-400 text-[11px]">
            仅预选准确匹配且有改动的行。需确认的行可手动勾选。筛选只改变显示范围。
          </p>
          <div
            ref={list}
            aria-label="逐句对齐"
            className="rounded bg-surface-950 mt-2 max-h-[48vh] min-h-24 overflow-y-auto divide-y divide-surface-800"
          >
            {!filtered.length && <p className="text-slate-400 text-center py-6">此分类没有字幕</p>}
            {filtered.slice(page * pageSize, (page + 1) * pageSize).map((item) => {
              const { row, range, state, index } = item;
              return (
                <label key={index} className="flex gap-3 items-start p-3 hover:bg-surface-800/50">
                  <input
                    className="mt-0.5 accent-indigo-400"
                    type="checkbox"
                    aria-label={`回填第${index + 1}条`}
                    disabled={!item.change}
                    checked={checked.has(index)}
                    onChange={(e) => {
                      const next = new Set(checked);
                      if (e.target.checked) next.add(index);
                      else next.delete(index);
                      setChecked(next);
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-3">
                      <span className="truncate flex-1">
                        #{index + 1} {row?.name}
                      </span>
                      <span
                        className={
                          state === "准确"
                            ? "text-emerald-300"
                            : state === "需确认"
                              ? "text-amber-300"
                              : "text-slate-400"
                        }
                      >
                        {item.reason}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-4 mt-1.5">
                      <div className="min-w-0 text-slate-400">
                        <div className="tabular-nums text-[11px]">
                          原文 {row && `${formatTimecode(row.start)} – ${formatTimecode(row.end)}`}
                        </div>
                        <div className="whitespace-pre-wrap break-words leading-relaxed">
                          {row?.text || "—"}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="tabular-nums text-[11px] text-indigo-300">
                          校对{" "}
                          {range &&
                            `${formatTimecode(range.startMs * 1000)} – ${formatTimecode(range.endMs * 1000)}`}
                        </div>
                        <div className="whitespace-pre-wrap break-words leading-relaxed">
                          {item.text || "—"}
                        </div>
                      </div>
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button
              className={button}
              onClick={() => {
                setPreview(null);
                setError("");
              }}
            >
              返回编辑
            </button>
            {pages > 1 && (
              <>
                <button className={button} disabled={!page} onClick={() => setPage(page - 1)}>
                  上一页
                </button>
                <span>
                  {page + 1}/{pages}
                </span>
                <button
                  className={button}
                  disabled={page + 1 === pages}
                  onClick={() => setPage(page + 1)}
                >
                  下一页
                </button>
              </>
            )}
            <span className="ml-auto text-slate-400">可一次撤销</span>
            <button className={button} onClick={close}>
              取消
            </button>
            <button className={primary} onClick={apply} disabled={!checked.size || stale}>
              回填所选 {checked.size} 镜
            </button>
          </div>
        </>
      )}
      {(error || stale) && (
        <p className="mt-2 text-rose-300" role="alert">
          {stale ? "工程已变化，请关闭并重新核对。" : error}
        </p>
      )}
    </dialog>
  );
}
