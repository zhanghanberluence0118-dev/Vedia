import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Plus,
  Repeat,
  Check,
  ChevronLeft,
  ChevronUp,
  ChevronDown,
  Download,
  Flag,
  Pencil,
  Trash2,
  Search,
  X,
  RotateCcw,
  LocateFixed,
  MessageSquareText,
} from "lucide-react";
import { anchor, locateMark, newMark, reviewItems, type ReviewItem } from "../lib/director";
import { errorMessage, exportDocumentDialog, isTauriEnv } from "../lib/api";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";

import { seekTo } from "../lib/monitor";
import { composingText } from "../lib/documentInput";
import "../styles/director.css";
export { ReviewEditor } from "./ReviewEditor";

const filters = ["未解决", "待复核", "待补镜", "已解决", "全部"] as const;

export function useDirectorReview(reveal?: () => void) {
  const project = useWorkbenchStore((s) => s.project);
  const serial = useWorkbenchStore((s) => s.documentSerial);
  const items = useMemo(() => reviewItems(assembleEpisode(project)), [project]);
  const [open, show] = useState(false);
  const setOpen = (value: boolean) => {
    const s = useWorkbenchStore.getState();
    if (!value && s.loopRange?.reviewId) s.setIsPlaying(false);
    if (value) reveal?.();
    show(value);
  };
  const [editing, setEditing] = useState<ReviewItem | null>(null);
  const [focused, setFocused] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]>("未解决");

  useEffect(() => {
    setFilter("未解决");
    setFocused("");
    setQuery("");
    setEditing(null);
  }, [project.id, project.active_episode_id, serial]);

  const jump = (item: ReviewItem, reset = false) => {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel) return;
    seekTo(item.time);
    setOpen(true);
    setFocused(item.mark.id);
    if (reset) {
      setFilter(item.mark.resolved ? "已解决" : "未解决");
      setQuery("");
    }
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

  return {
    items,
    open,
    setOpen,
    editing,
    setEditing,
    focused,
    filter,
    setFilter,
    query,
    setQuery,
    jump,
    add,
  };
}

export type ReviewControls = ReturnType<typeof useDirectorReview>;

const pageSize = 48;

function notesInView(items: ReviewItem[], filter: (typeof filters)[number], query: string) {
  const pending = items.filter((i) => !i.mark.resolved);
  const byFilter = {
    未解决: pending,
    待复核: pending.filter((i) => i.reason),
    待补镜: pending.filter((i) => i.mark.redo),
    已解决: items.filter((i) => i.mark.resolved),
    全部: items,
  };
  const words = query.trim().normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = byFilter[filter];
  const visible = !words.length
    ? filtered
    : filtered.filter(({ shot, mark, reason, time }) => {
        const row = [
          shot.title,
          mark.text,
          mark.category,
          reason,
          formatTimecode(time),
          shot.picture_take?.label,
          shot.voice_take?.label,
          shot.dialogue_text,
        ]
          .join(" ")
          .normalize("NFKC")
          .toLowerCase();
        return words.every((word) => row.includes(word));
      });
  return { byFilter, visible };
}

export function ReviewPanel({ review }: { review: ReviewControls }) {
  const { items, filter, setFilter, focused, query, setQuery } = review;
  const list = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [finding, setFinding] = useState(false);
  const [confirm, setConfirm] = useState("");
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const looping = useWorkbenchStore((s) => s.loopRange?.reviewId);
  const { setIsPlaying, loopReview, putReview, deleteReview, setBusy, showToast } =
    useWorkbenchStore.getState();
  const { byFilter, visible } = useMemo(
    () => notesInView(items, filter, query),
    [items, filter, query],
  );
  const at = visible.findIndex((i) => i.mark.id === focused);
  const searching = finding || !!query;
  // Keep a bounded number of variable-height rows mounted even for long
  // reviews. Filtering and previous/next always address the entire result.
  const pages = Math.ceil(visible.length / pageSize);
  const [requested, setPage] = useState(0);
  const page = Math.min(requested, Math.max(0, pages - 1));
  const start = page * pageSize;
  useLayoutEffect(() => {
    if (at >= 0) setPage(Math.floor(at / pageSize));
    else setPage(0);
  }, [focused, filter, query]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [page, filter, query]);

  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
    setConfirm("");
  }, [focused, filter, query, items, page]);
  useEffect(() => {
    if (searching) search.current?.focus();
  }, [searching]);
  useLayoutEffect(() => {
    if (confirm) cancelDelete.current?.focus({ preventScroll: true });
  }, [confirm]);
  function cancelRemoval(card: HTMLElement | null) {
    setConfirm("");
    requestAnimationFrame(() => card?.querySelector<HTMLButtonElement>(".notes-delete")?.focus());
  }
  function updateFilter(value: typeof filter) {
    if (looping) setIsPlaying(false);
    setFilter(value);
  }
  function resetSearch() {
    setQuery("");
    setFinding(false);
    searchToggle.current?.focus();
  }
  function move(delta: number, from = at, focus = false) {
    if (!visible.length || busy) return;
    // Start at the nearest matching issue in the requested direction.
    const time = useWorkbenchStore.getState().playheadUs;
    let n = from + delta;
    if (from < 0) {
      n = visible.findIndex((i) => i.time >= time);
      if (n === -1) n = 0;
      if (delta < 0 && visible[n].time !== time) n--;
    }
    const index = (n + visible.length) % visible.length;
    setPage(Math.floor(index / pageSize));
    const next = visible[index];
    review.jump(next);
    if (focus)
      requestAnimationFrame(() =>
        selected.current?.querySelector<HTMLButtonElement>(".notes-go")?.focus(),
      );
  }
  async function download() {
    if (useWorkbenchStore.getState().busyLabel || !byFilter.待补镜.length) return;
    setIsPlaying(false);
    setBusy("正在导出补镜清单…");
    try {
      const path = await exportDocumentDialog(useWorkbenchStore.getState().project, "retakes");
      if (path)
        showToast("success", (isTauriEnv() ? "已导出补镜清单到 " : "已请求下载补镜清单 ") + path);
    } catch (e) {
      showToast("error", errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <aside aria-label="导演审片" className="notes-panel">
      <div className="notes-head">
        <div className="notes-title">
          <button className="vd-icon" onClick={() => review.setOpen(false)} title="返回选片">
            <ChevronLeft size={17} />
            <span>返回选片</span>
          </button>
          <h2>本集审片</h2>
          <button
            className="vd-icon"
            ref={searchToggle}
            aria-label="查找批注"
            title="查找批注"
            aria-expanded={searching}
            onClick={() => (searching ? resetSearch() : setFinding(true))}
          >
            <Search size={15} />
          </button>
          <button
            className="vd-icon"
            aria-label="加批注 · N"
            title="添加审片批注 (N)"
            onClick={review.add}
            disabled={busy}
          >
            <Plus size={18} />
          </button>
        </div>
        {searching && (
          <div className="notes-search">
            <Search size={14} />
            <input
              aria-label="批注关键词"
              type="text"
              placeholder="批注、镜头、台词…"
              value={query}
              ref={search}
              onChange={(e) => {
                if (looping) setIsPlaying(false);
                setQuery(e.currentTarget.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || composingText()) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) setQuery("");
                  else resetSearch();
                } else if (e.key === "Enter" || e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  e.stopPropagation();
                  move(e.key === "ArrowUp" || e.shiftKey ? -1 : 1);
                }
              }}
            />
            <button className="vd-icon" aria-label="结束查找批注" onClick={resetSearch}>
              <X size={14} />
            </button>
          </div>
        )}
        <div className="notes-filters">
          <label>
            <select
              aria-label="筛选批注"
              value={filter}
              onChange={(e) => updateFilter(e.currentTarget.value as typeof filter)}
            >
              {filters.map((f) => (
                <option key={f} value={f}>
                  {f} · {byFilter[f].length}
                </option>
              ))}
            </select>
            <ChevronDown size={13} />
          </label>
          <span role="status">
            {at >= 0 ? at + 1 + " / " + visible.length : visible.length + " 条"}
          </span>
          <button
            className="vd-icon"
            disabled={!visible.length || busy}
            title="上一条批注"
            aria-label="上一条批注"
            onClick={() => move(-1)}
          >
            <ChevronUp size={16} />
          </button>
          <button
            className="vd-icon"
            disabled={!visible.length || busy}
            title="下一条批注"
            aria-label="下一条批注"
            onClick={() => move(1)}
          >
            <ChevronDown size={16} />
          </button>
        </div>
      </div>
      <div className="notes-body" ref={list}>
        {!visible.length && (
          <div className="notes-empty">
            <MessageSquareText size={23} />
            <p>
              {!items.length
                ? "播放时按 N，标记当前画面的问题。"
                : query
                  ? "没有匹配的批注"
                  : "当前筛选下没有批注"}
            </p>
            {!items.length ? (
              <button className="vd-button" onClick={review.add} disabled={busy}>
                添加批注
              </button>
            ) : (
              <button
                className="vd-button"
                onClick={() => {
                  resetSearch();
                  updateFilter("全部");
                }}
              >
                查看全部
              </button>
            )}
          </div>
        )}
        {visible.slice(start, start + pageSize).map((item, offset) => {
          const index = start + offset;
          const { mark: m, shot, reason, time } = item;
          const update = (patch: Partial<typeof m>) => putReview(shot.shot_id, { ...m, ...patch });
          return (
            <article
              key={m.id}
              ref={focused === m.id ? selected : undefined}
              data-current={m.id === focused}
              onKeyDown={(e) => {
                if (e.key === "Escape" && confirm === m.id) {
                  e.preventDefault();
                  e.stopPropagation();
                  cancelRemoval(e.currentTarget);
                }
              }}
            >
              <button
                className="notes-go"
                title="定位到批注"
                aria-current={m.id === focused ? true : undefined}
                onClick={() => review.jump(item)}
                onKeyDown={(e) => {
                  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing)
                    return;
                  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    e.stopPropagation();
                    move(e.key === "ArrowUp" ? -1 : 1, index, true);
                  }
                }}
              >
                <span className="notes-where">
                  <time>{formatTimecode(time)}</time>
                  <span>
                    第 {shot.scene_number} 场 · {shot.title}
                  </span>
                </span>
                <span className="notes-copy">
                  <span>{m.category}</span>
                  {m.text}
                </span>
              </button>
              {!m.resolved && reason && (
                <div className="notes-stale">
                  <p>待复核 · {reason}</p>
                  <button
                    onClick={() => {
                      const t = useWorkbenchStore.getState().playheadUs;
                      if (
                        t < shot.timeline_start_us ||
                        t >= shot.timeline_start_us + shot.duration_us
                      ) {
                        showToast("info", "请先将播放头定位到该镜头内。");
                        return;
                      }
                      setIsPlaying(false);
                      update(anchor(shot, t));
                    }}
                  >
                    <LocateFixed size={13} />
                    重新绑定到本镜播放头
                  </button>
                </div>
              )}
              <div className="notes-actions">
                {confirm === m.id ? (
                  <>
                    <button
                      className="vd-button is-quiet"
                      ref={cancelDelete}
                      onClick={(e) => cancelRemoval(e.currentTarget.closest("article"))}
                    >
                      取消
                    </button>
                    <button
                      className="vd-button is-danger"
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
                      className="notes-action"
                      title="循环播放批注前后各 1 秒"
                      aria-pressed={looping === m.id}
                      onClick={() => {
                        review.jump(item);
                        if (looping !== m.id) loopReview(m.id, time);
                      }}
                    >
                      <Repeat size={14} />
                      {looping === m.id ? "停止" : "回放"}
                    </button>
                    <button className="notes-action" onClick={() => update({ resolved: !m.resolved })}>
                      {m.resolved ? (
                        <>
                          <RotateCcw size={13} />
                          重新打开
                        </>
                      ) : (
                        <>
                          <Check size={15} />
                          解决
                        </>
                      )}
                    </button>
                    {!m.resolved && (
                      <button
                        className="vd-icon notes-flag"
                        aria-pressed={m.redo}
                        aria-label={m.redo ? "待补镜" : "加入补镜"}
                        title={m.redo ? "移出补镜清单" : "加入补镜清单"}
                        onClick={() => update({ redo: !m.redo })}
                      >
                        <Flag size={14} fill={m.redo ? "currentColor" : "none"} />
                      </button>
                    )}
                    <button
                      className="vd-icon notes-edit"
                      title="编辑批注"
                      onClick={() => {
                        review.jump(item);
                        review.setEditing(item);
                      }}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      className="vd-icon notes-delete"
                      title="删除批注"
                      onClick={() => setConfirm(m.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {pages > 1 && (
        <div className="notes-pages">
          <button
            className="vd-button is-quiet"
            aria-label="上一页批注"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </button>
          <span>
            {page + 1} / {pages}
          </span>
          <button
            className="vd-button is-quiet"
            aria-label="下一页批注"
            disabled={page + 1 >= pages}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
      <div className="notes-foot">
        <button
          className="vd-button is-quiet"
          disabled={!byFilter.待复核.length}
          onClick={() => {
            setQuery("");
            updateFilter("待复核");
          }}
        >
          待复核 {byFilter.待复核.length}
        </button>
        <button
          className="vd-button"
          disabled={busy || !byFilter.待补镜.length}
          onClick={download}
          title="导出本集所有未解决的补镜要求"
        >
          <Download size={14} />
          导出补镜清单 ({byFilter.待补镜.length})
        </button>
      </div>
    </aside>
  );
}
