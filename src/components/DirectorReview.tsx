import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkPlus,
  Repeat,
  Check,
  ChevronLeft,
  Download,
  Flag,
  Pencil,
  Trash2,
} from "lucide-react";
import { anchor, locateMark, newMark, reviewItems, type ReviewItem } from "../lib/director";
import { errorMessage, exportDocumentDialog, isTauriEnv } from "../lib/api";
import {
  downloadText,
  episodeMarkers,
  markerStatusLabel,
  newMarker,
  reviewJson,
  reviewMarkdown,
} from "../lib/markers";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Marker } from "../types/vedia";

const categories = ["接戏", "人物", "口型", "穿帮", "声音", "其他"];
const filters = ["未解决", "待复核", "待补镜", "已解决", "全部"] as const;

export function useDirectorReview() {
  const project = useWorkbenchStore((s) => s.project);
  const items = useMemo(() => reviewItems(assembleEpisode(project)), [project]);
  const [open, show] = useState(false);
  const setOpen = (value: boolean) => {
    const s = useWorkbenchStore.getState();
    if (!value && s.loopRange?.reviewId) s.setIsPlaying(false);
    show(value);
  };
  const [editing, setEditing] = useState<ReviewItem | null>(null);
  const [editingMarker, setEditingMarker] = useState<Marker | null>(null);
  const [focused, setFocused] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]>("未解决");

  useEffect(() => {
    setFilter("未解决");
    setFocused("");
    setEditing(null);
    setEditingMarker(null);
  }, [project.id, project.active_episode_id]);

  const jump = (item: ReviewItem, reset = false) => {
    const state = useWorkbenchStore.getState();
    state.setIsPlaying(false);
    state.selectShot(item.shot.shot_id, false);
    state.setPlayheadUs(item.time);
    setOpen(true);
    setFocused(item.mark.id);
    if (reset) setFilter(item.mark.resolved ? "已解决" : "未解决");
  };

  const add = useCallback(() => {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel) return;
    const shots = assembleEpisode(state.project);
    const time = state.playheadUs;
    const shot =
      shots.find((s) => time < s.timeline_start_us + s.duration_us) ?? shots[shots.length - 1];
    if (!shot) {
      state.showToast("info", "请先添加镜头");
      return;
    }
    state.setIsPlaying(false);
    setEditing(locateMark(shot, newMark(shot, time)));
  }, []);

  const addMarker = useCallback(() => {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel) return;
    state.setIsPlaying(false);
    setOpen(true);
    setEditingMarker(newMarker(state.playheadUs));
  }, []);

  const jumpMarker = (marker: Marker) => {
    const state = useWorkbenchStore.getState();
    const shots = assembleEpisode(state.project);
    const shot =
      shots.find((s) => marker.time_us < s.timeline_start_us + s.duration_us) ?? shots[shots.length - 1];
    state.setIsPlaying(false);
    if (shot) state.selectShot(shot.shot_id, false);
    state.setPlayheadUs(marker.time_us);
    setOpen(true);
    setFocused(marker.id);
  };

  return {
    items,
    open,
    setOpen,
    editing,
    setEditing,
    editingMarker,
    setEditingMarker,
    focused,
    filter,
    setFilter,
    jump,
    jumpMarker,
    add,
    addMarker,
  };
}

export type ReviewControls = ReturnType<typeof useDirectorReview>;

export function ReviewEditor({ review, item }: { review: ReviewControls; item: ReviewItem }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { shot, mark } = item;
  const [text, setText] = useState(mark.text);
  const [category, setCategory] = useState(mark.category);
  const [redo, setRedo] = useState(mark.redo);
  const existing = shot.review_marks.some((m) => m.id === mark.id);
  const close = () => review.setEditing(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("textarea")?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      aria-label="审片批注"
      ref={dialog}
      onCancel={close}
      className="w-[430px] text-slate-100 bg-surface-900 border border-surface-700 rounded-xl shadow-xl backdrop:bg-black/60"
    >
      <form
        className="p-5 text-xs space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const updated = { ...mark, text: text.trim(), category, redo };
          useWorkbenchStore.getState().putReview(shot.shot_id, updated);
          review.jump({ ...item, mark: updated }, true);
          close();
        }}
      >
        <div className="flex justify-between items-center">
          <h2 className="font-semibold text-base">{existing ? "编辑批注" : "添加审片批注"}</h2>
          <span className="font-mono text-indigo-300">{formatTimecode(item.time)}</span>
        </div>
        <p className="text-slate-400 truncate">
          第 {shot.scene_number} 场 · {shot.title} · {shot.picture_take?.label ?? "暂无画面"}
        </p>
        <div className="flex gap-1">
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={category === c}
              onClick={() => setCategory(c)}
              className={`flex-1 py-1.5 rounded ${category === c ? "bg-indigo-600 text-white" : "bg-surface-800 hover:bg-surface-700 text-slate-300"}`}
            >
              {c}
            </button>
          ))}
        </div>
        <textarea
          rows={4}
          aria-label="问题描述"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={1000}
          placeholder="例如，上一镜右手拿杯，这里变成了左手…"
          className="w-full p-3 resize-none leading-relaxed text-sm bg-surface-950 rounded-lg border border-surface-700 focus:border-indigo-400 outline-none"
        />
        <label className="flex items-center gap-2 cursor-pointer text-amber-200">
          <input
            type="checkbox"
            checked={redo}
            className="accent-amber-400"
            onChange={(e) => setRedo(e.target.checked)}
          />
          加入补镜清单
        </label>
        <div className="flex justify-end gap-4 items-center">
          <button type="button" onClick={close}>
            取消
          </button>
          <button
            disabled={!text.trim()}
            className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 rounded px-4 py-2"
          >
            保存批注
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function MarkerEditor({
  marker,
  close,
  review,
}: {
  marker: Marker;
  close: () => void;
  review: ReviewControls;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(marker.text);
  const existing = episodeMarkers(useWorkbenchStore.getState().project).some((m) => m.id === marker.id);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector("textarea")?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      aria-label="时间码批注"
      ref={dialog}
      onCancel={close}
      className="w-[430px] text-slate-100 bg-surface-900 border border-surface-700 rounded-xl shadow-xl backdrop:bg-black/60"
    >
      <form
        className="p-5 text-xs space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const updated = { ...marker, text: text.trim() };
          useWorkbenchStore.getState().putMarker(updated);
          review.jumpMarker(updated);
          close();
        }}
      >
        <div className="flex justify-between items-center">
          <h2 className="font-semibold text-base">{existing ? "编辑时间码批注" : "添加时间码批注"}</h2>
          <span className="font-mono text-indigo-300">{formatTimecode(marker.time_us)}</span>
        </div>
        <textarea
          rows={4}
          aria-label="修改意见"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={1000}
          placeholder="例如，这一帧口型需要重配…"
          className="w-full p-3 resize-none leading-relaxed text-sm bg-surface-950 rounded-lg border border-surface-700 focus:border-indigo-400 outline-none"
        />
        <div className="flex justify-end gap-4 items-center">
          <button type="button" onClick={close}>
            取消
          </button>
          <button
            disabled={!text.trim()}
            className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 rounded px-4 py-2"
          >
            保存标记
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function ReviewPanel({ review }: { review: ReviewControls }) {
  const { items, filter, setFilter, focused } = review;
  const ref = useRef<HTMLElement>(null);
  const [confirm, setConfirm] = useState("");
  const busy = useWorkbenchStore((s) => s.busyLabel);
  const looping = useWorkbenchStore((s) => s.loopRange?.reviewId);
  const { setIsPlaying, loopReview } = useWorkbenchStore.getState();
  const { putReview, deleteReview, putMarker, deleteMarker, setBusy, showToast } =
    useWorkbenchStore.getState();
  const project = useWorkbenchStore((s) => s.project);
  const markers = episodeMarkers(project);
  const pending = items.filter((i) => !i.mark.resolved);
  const retakes = pending.filter((i) => i.mark.redo);
  const stale = pending.filter((i) => i.reason);
  const visible =
    filter === "全部"
      ? items
      : filter === "已解决"
        ? items.filter((i) => i.mark.resolved)
        : filter === "待复核"
          ? stale
          : filter === "待补镜"
            ? retakes
            : pending;

  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
    setConfirm("");
  }, [focused, filter]);

  async function download() {
    if (!isTauriEnv()) {
      showToast("info", "请在桌面版导出补镜清单。");
      return;
    }
    setBusy("正在导出补镜清单…");
    try {
      const path = await exportDocumentDialog(useWorkbenchStore.getState().project, "retakes");
      if (path) showToast("success", "已导出补镜清单到 " + path);
    } catch (e) {
      showToast("error", errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <aside
      aria-label="导演审片"
      className="w-80 shrink-0 flex flex-col bg-surface-900 border-l border-surface-700 text-xs min-h-0"
    >
      <div className="p-3 border-b border-surface-700 space-y-3">
        <div className="flex items-center justify-between">
          <button
            onClick={() => review.setOpen(false)}
            className="flex items-center text-slate-300 hover:text-white"
          >
            <ChevronLeft size={14} />
            返回选片
          </button>
          <div className="flex gap-1">
            <button
              onClick={review.addMarker}
              className="flex items-center gap-1 rounded bg-surface-800 hover:bg-surface-700 px-2 py-1.5"
            >
              标记 · M
            </button>
            <button
              onClick={review.add}
              className="flex items-center gap-1 rounded bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5"
            >
              <BookmarkPlus size={14} />
              加批注 · N
            </button>
          </div>
        </div>
        <div className="flex items-center justify-between">
          <strong className="text-sm">
            本集审片 <span className="text-indigo-300 font-mono">{pending.length}</span>
          </strong>
          <select
            aria-label="筛选批注"
            value={filter}
            onChange={(e) => {
              if (looping) setIsPlaying(false);
              setFilter(e.target.value as typeof filter);
            }}
            className="bg-surface-800 px-2 py-1 rounded"
          >
            {filters.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="overflow-y-auto flex-1 p-2.5 space-y-2">
        {!visible.length && (
          <div className="text-center px-5 py-8 text-slate-400 leading-relaxed">
            <Flag className="mx-auto mb-3 text-indigo-300" size={22} />
            {items.length ? "当前筛选下没有批注" : "播放时按 N，标记当前画面的问题。"}
          </div>
        )}
        {visible.map((item) => {
          const { mark: m, shot, reason, time } = item;
          const update = (patch: Partial<typeof m>) => putReview(shot.shot_id, { ...m, ...patch });
          return (
            <article
              key={m.id}
              ref={focused === m.id ? ref : undefined}
              className={`rounded-lg p-2.5 border space-y-2 ${focused === m.id ? "bg-indigo-500/10 border-indigo-400/60" : "bg-surface-850 border-surface-700"}`}
            >
              <button
                className="block text-left w-full group"
                onClick={() => review.jump(item)}
                title="定位到批注"
              >
                <div className="flex gap-2 items-center">
                  <span className="font-mono text-indigo-300 group-hover:underline">
                    {formatTimecode(time)}
                  </span>
                  <span className="truncate text-slate-400">
                    第 {shot.scene_number} 场 · {shot.title}
                  </span>
                  <span className="ml-auto shrink-0 text-slate-300">{m.category}</span>
                </div>
                <p className="whitespace-pre-wrap break-words mt-2 leading-relaxed">{m.text}</p>
              </button>
              {!m.resolved && reason && (
                <div className="rounded bg-amber-400/10 px-2 py-1.5 text-amber-200 text-[11px]">
                  <p>待复核 · {reason}</p>
                  <button
                    className="underline mt-1"
                    onClick={() => {
                      const t = useWorkbenchStore.getState().playheadUs;
                      if (
                        t < shot.timeline_start_us ||
                        t >= shot.timeline_start_us + shot.duration_us
                      ) {
                        showToast("info", "请先将播放头定位到该镜头内。");
                        return;
                      }
                      useWorkbenchStore.getState().setIsPlaying(false);
                      update(anchor(shot, t));
                    }}
                  >
                    重新绑定到本镜播放头
                  </button>
                </div>
              )}
              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                {confirm === m.id ? (
                  <>
                    <button onClick={() => setConfirm("")}>取消</button>
                    <button
                      className="text-rose-300"
                      onClick={() => {
                        deleteReview(shot.shot_id, m.id);
                        setConfirm("");
                      }}
                    >
                      确认删除批注
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      title="循环播放批注前后各 1 秒"
                      aria-pressed={looping === m.id}
                      className="flex items-center gap-1 text-indigo-300 hover:text-white"
                      onClick={() => {
                        review.jump(item);
                        if (looping !== m.id) loopReview(m.id, time);
                      }}
                    >
                      <Repeat size={13} />
                      {looping === m.id ? "停止" : "回放"}
                    </button>
                    <button
                      onClick={() => update({ resolved: !m.resolved })}
                      className="flex items-center gap-1 hover:text-emerald-300"
                    >
                      <Check size={13} />
                      {m.resolved ? "重新打开" : "解决"}
                    </button>
                    {!m.resolved && (
                      <button
                        aria-pressed={m.redo}
                        onClick={() => update({ redo: !m.redo })}
                        className={`flex items-center gap-1 ${m.redo ? "text-amber-300" : "hover:text-white"}`}
                      >
                        <Flag size={12} />
                        {m.redo ? "待补镜" : "加入补镜"}
                      </button>
                    )}
                    <button
                      className="ml-auto hover:text-white"
                      title="编辑批注"
                      onClick={() => {
                        review.jump(item);
                        review.setEditing(item);
                      }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      title="删除批注"
                      className="hover:text-rose-300"
                      onClick={() => setConfirm(m.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
      <div className="border-t border-surface-700 p-2.5 space-y-2 max-h-48 overflow-y-auto" aria-label="时间码标记">
        <div className="flex items-center justify-between">
          <strong>时间码标记 {markers.length}</strong>
          <div className="flex gap-2">
            <button
              className="text-indigo-300"
              onClick={() => {
                const current = useWorkbenchStore.getState().project;
                if (isTauriEnv()) {
                  void exportDocumentDialog(current, "review_md")
                    .then((path) => path && showToast("success", "已导出审片意见到 " + path))
                    .catch((e) => showToast("error", errorMessage(e)));
                } else {
                  downloadText(`${current.name}-审片意见.md`, reviewMarkdown(current), "text/markdown");
                  showToast("success", "已导出审片意见 Markdown");
                }
              }}
            >
              导出 MD
            </button>
            <button
              className="text-indigo-300"
              onClick={() => {
                const current = useWorkbenchStore.getState().project;
                if (isTauriEnv()) {
                  void exportDocumentDialog(current, "review_json")
                    .then((path) => path && showToast("success", "已导出审片意见到 " + path))
                    .catch((e) => showToast("error", errorMessage(e)));
                } else {
                  downloadText(`${current.name}-审片意见.json`, reviewJson(current), "application/json");
                  showToast("success", "已导出审片意见 JSON");
                }
              }}
            >
              导出 JSON
            </button>
          </div>
        </div>
        {!markers.length && <p className="text-slate-400">按 M 在播放头添加时间码批注。</p>}
        {markers.map((marker) => (
          <article key={marker.id} className="rounded-lg border border-surface-700 bg-surface-950 p-2 space-y-1">
            <button className="block w-full text-left" onClick={() => review.jumpMarker(marker)} title="定位到标记">
              <span className="font-mono text-sky-300">{formatTimecode(marker.time_us)}</span>
              <span className="ml-2 text-slate-400">{markerStatusLabel(marker.status)}</span>
              <p className="mt-1 text-slate-200">{marker.text}</p>
            </button>
            <div className="flex gap-3 text-[11px] text-slate-400">
              <button
                onClick={() =>
                  putMarker({
                    ...marker,
                    status: marker.status === "resolved" ? "pending" : "resolved",
                  })
                }
              >
                {marker.status === "resolved" ? "标为待改" : "标为已解决"}
              </button>
              <button onClick={() => review.setEditingMarker(marker)}>编辑</button>
              <button className="text-rose-300" onClick={() => deleteMarker(marker.id)}>
                删除标记
              </button>
            </div>
          </article>
        ))}
      </div>
      <div className="border-t border-surface-700 p-3 flex justify-between items-center">
        <button
          onClick={() => {
            if (looping) setIsPlaying(false);
            setFilter("待复核");
          }}
          className="text-amber-200"
        >
          待复核 {stale.length}
        </button>
        <button
          disabled={!!busy || !retakes.length}
          onClick={download}
          className="px-3 py-2 flex items-center gap-1 rounded bg-surface-800 hover:bg-surface-700 disabled:opacity-50"
        >
          <Download size={14} />
          导出补镜清单 ({retakes.length})
        </button>
      </div>
    </aside>
  );
}
