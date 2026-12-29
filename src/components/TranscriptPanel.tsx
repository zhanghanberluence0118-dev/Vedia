import {
  ArrowLeft,
  Captions,
  CaptionsOff,
  ChevronDown,
  ChevronUp,
  Ellipsis,
  LocateFixed,
  Search,
  WrapText,
  X,
} from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../lib/api";
import { composingText } from "../lib/documentInput";
import { shortcutText } from "../lib/keys";
import { lineBreaks } from "../lib/subtitleLines";
import { cue, filters, matches, replacements, type Cue, type CueFilter } from "../lib/subtitles";
import { formatTimecode } from "../lib/time";
import { shotAt } from "../lib/timeline";
import { assembleEpisode, useWorkbenchStore as store } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import { DialogueReview, type DialoguePlan } from "./DialogueReview";
import { LibraryMenu, menuBelow, type MenuPosition } from "./LibraryControls";
import { ProofPager } from "./ProofReview";
import { SrtImport } from "./SrtImport";
import "../styles/transcript.css";

const rule = "开启字幕后检查空白、每秒超过 8 字、单行超过 16 字或超过两行。按非空白字符估算。";
const pageSize = 48;

export function TranscriptPanel({ close }: { close: () => void }) {
  const project = store((s) => s.project);
  const serial = store((s) => s.documentSerial);
  return (
    <EpisodeEditor
      key={serial + ":" + project.id + ":" + project.active_episode_id}
      project={project}
      close={close}
    />
  );
}

function EpisodeEditor({ project, close }: { project: Project; close: () => void }) {
  const shots = useMemo(() => assembleEpisode(project), [project]);
  const rows = useMemo(() => shots.map(cue), [shots]);
  const index = store((s) => shotAt(shots, s.playheadUs));
  const current = rows[index];
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<CueFilter>("全部");
  const [follow, setFollow] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [importing, setImporting] = useState<{ project: Project; rows: Cue[] } | null>(null);
  const [showReplace, setShowReplace] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [preview, setPreview] = useState<DialoguePlan | null>(null);
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  const [page, setPage] = useState(() => Math.floor(Math.max(0, index) / pageSize));
  const [pending, setPending] = useState<{ id: string; focus: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const { setIsPlaying, updateShotText, selectShot, showToast } = store.getState();
  const issues = useMemo(() => rows.filter((row) => row.warnings.length).length, [rows]);
  const visible = useMemo(
    () => rows.filter((row) => matches(row, query, filter)),
    [rows, query, filter],
  );
  // Include the active field even after typing resolves its last warning or
  // search hit. Preserve chronological order and never mutate the result set.
  const displayed = useMemo(() => {
    if (!editing || visible.length === rows.length) return visible;
    return rows.filter((row) => row.id === editing || matches(row, query, filter));
  }, [editing, visible, rows, query, filter]);
  const pages = Math.max(1, Math.ceil(displayed.length / pageSize));
  const here = Math.min(page, pages - 1);
  const start = here * pageSize;
  const canReplace = !!(query && visible.length && query !== replacement);
  useLayoutEffect(() => {
    if (page >= pages) setPage(pages - 1);
  }, [page, pages]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [here, filter, query]);
  useLayoutEffect(() => {
    if (follow && !editing && current) setPending({ id: current.id, focus: false });
  }, [index, follow]);
  useLayoutEffect(() => {
    if (!pending) return;
    const spot = displayed.findIndex((row) => row.id === pending.id);
    if (spot >= 0) {
      const target = Math.floor(spot / pageSize);
      if (target !== here) {
        setPage(target);
        return;
      }
      const el = list.current?.querySelector<HTMLElement>('[data-cue="' + displayed[spot].index + '"]');
      el?.scrollIntoView({ block: "nearest" });
      if (pending.focus) el?.querySelector("textarea")?.focus({ preventScroll: true });
    }
    setPending(null);
  }, [pending, here, displayed]);

  function jump(row: Cue, focus = false) {
    setIsPlaying(false);
    selectShot(row.id, true);
    setPending({ id: row.id, focus });
  }
  function navigate(step: 1 | -1, field?: Cue) {
    const origin = field?.index ?? index;
    const next =
      step === 1
        ? (visible.find((row) => row.index > origin) ?? visible[0])
        : ([...visible].reverse().find((row) => row.index < origin) ?? visible[visible.length - 1]);
    if (next) jump(next, !!field);
  }
  function find(text: string) {
    setQuery(text);
    setPage(0);
  }
  function narrow(value: CueFilter) {
    setFilter(value);
    setPage(0);
  }
  function locate() {
    find("");
    narrow("全部");
    setEditing(null);
    setFollow(true);
    if (!current) return;
    selectShot(current.id, false);
    setPending({ id: current.id, focus: false });
  }
  function review(mode: DialoguePlan["mode"]) {
    if (composingText() || store.getState().project !== project) return;
    try {
      const changes = mode === "wrap" ? lineBreaks(visible) : replacements(visible, query, replacement);
      if (!changes.length) {
        showToast(
          "info",
          mode === "wrap"
            ? "没有适合断成两行的字幕。仅检查已开启、17 至 32 字的单行台词。"
            : "未找到可替换的台词。",
        );
        return;
      }
      setIsPlaying(false);
      setPreview({ project, changes, mode });
    } catch (err) {
      showToast("error", errorMessage(err));
    }
  }
  function updateVisibility(enabled: boolean) {
    const ids = visible
      .filter((row) => (enabled ? !row.enabled && row.count : row.enabled))
      .map((row) => row.id);
    if (!store.getState().setSubtitleVisibility(project, ids, enabled)) return;
    showToast(
      "success",
      "已" + (enabled ? "开启" : "关闭") + " " + ids.length + " 镜字幕，可一次撤销。",
    );
  }
  return (
    <aside aria-label="字幕校对" className="transcript-editor">
      <div className="transcript-tools">
        <div className="transcript-head">
          <button className="vd-icon" aria-label="返回版本池" title="返回版本池" onClick={close}>
            <ArrowLeft size={16} />
          </button>
          <h2>字幕校对</h2>
          <button
            className="vd-button is-quiet"
            disabled={!rows.length}
            onClick={() => {
              setIsPlaying(false);
              setImporting({ project, rows });
            }}
          >
            回填 SRT
          </button>
          <button
            className="vd-icon"
            aria-label="更多字幕操作"
            title="更多字幕操作"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            disabled={!visible.length}
            onClick={(e) => setMenu(menuBelow(e.currentTarget))}
          >
            <Ellipsis size={17} />
          </button>
        </div>
        <div className="transcript-find">
          <div className="transcript-query">
            <Search size={13} />
            <input
              aria-label="查找台词"
              ref={search}
              spellCheck={false}
              placeholder="查找台词"
              value={query}
              onChange={(e) => find(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229 || composingText()) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  navigate(e.shiftKey ? -1 : 1);
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) find("");
                  else e.currentTarget.blur();
                }
              }}
            />
            {query && (
              <button
                aria-label="清除查找"
                className="vd-icon"
                onClick={() => {
                  find("");
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            className="vd-icon"
            disabled={!visible.length}
            title="上一条 · Shift + Enter"
            aria-label="上一条字幕"
            onClick={() => navigate(-1)}
          >
            <ChevronUp size={15} />
          </button>
          <button
            className="vd-icon"
            disabled={!visible.length}
            title="下一条 · Enter"
            aria-label="下一条字幕"
            onClick={() => navigate(1)}
          >
            <ChevronDown size={15} />
          </button>
          <button
            className="vd-button is-quiet"
            aria-expanded={showReplace}
            onClick={() => setShowReplace((v) => !v)}
          >
            替换
          </button>
        </div>
        {showReplace && (
          <div className="transcript-find">
            <input
              aria-label="替换为"
              placeholder="替换为，留空即删除"
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229 || composingText()) return;
                if (e.key === "Enter" && canReplace) {
                  e.preventDefault();
                  review("replace");
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setShowReplace(false);
                  search.current?.focus();
                }
              }}
            />
            <button className="vd-button" disabled={!canReplace} onClick={() => review("replace")}>
              预览替换
            </button>
          </div>
        )}
        <div className="transcript-filters">
          <div className="transcript-select">
            <select
              aria-label="筛选字幕"
              value={filter}
              onChange={(e) => narrow(e.target.value as CueFilter)}
            >
              {filters.map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
            <ChevronDown size={12} />
          </div>
          <span title={visible.length + " / " + rows.length + " 镜"}>{visible.length} 镜</span>
          <button
            className="vd-button is-quiet"
            aria-pressed={follow}
            title="播放时自动定位当前字幕"
            onClick={() => setFollow(!follow)}
          >
            跟随播放
          </button>
          <button
            className="vd-icon"
            title="清除筛选并定位播放头"
            aria-label="回到当前镜头"
            onClick={locate}
          >
            <LocateFixed size={15} />
          </button>
        </div>
      </div>
      <div className="transcript-lines" ref={list}>
        {!displayed.length && (
          <div className="transcript-empty">
            <p>{rows.length ? "没有符合条件的台词" : "当前集还没有镜头"}</p>
            {!!rows.length && (
              <button className="vd-button" onClick={locate}>
                清除筛选
              </button>
            )}
          </div>
        )}
        {displayed.slice(start, start + pageSize).map((row) => (
          <article key={row.id} data-cue={row.index} aria-current={index === row.index}>
            <div className="transcript-label">
              <button title={row.name + " · 定位到此镜"} onClick={() => jump(row)}>
                <time>{formatTimecode(row.start)}</time>
                <span>{row.name}</span>
              </button>
              <label>
                <input
                  type="checkbox"
                  aria-label={"第" + (row.index + 1) + "镜字幕开关"}
                  checked={row.enabled}
                  onChange={(e) => updateShotText(row.id, { subtitle_enabled: e.target.checked })}
                />
                字幕
              </label>
            </div>
            <textarea
              rows={2}
              aria-label={"第" + (row.index + 1) + "镜台词"}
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
                if (e.nativeEvent.isComposing || e.keyCode === 229 || composingText()) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.blur();
                }
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  navigate(e.shiftKey ? -1 : 1, row);
                }
              }}
            />
            <div className="transcript-info">
              <span>{((row.end - row.start) / 1e6).toFixed(2)} 秒</span>
              <span>{row.count} 字</span>
              <span>{row.cps.toFixed(1)} 字/秒</span>
              {!row.enabled && <span>已关闭</span>}
              {row.warnings.map((w) => (
                <strong key={w} title={rule}>
                  {w}
                </strong>
              ))}
            </div>
          </article>
        ))}
      </div>
      <div className="transcript-foot">
        <button
          title={rule}
          data-pending={!!issues || undefined}
          disabled={!issues && filter !== "待校对"}
          onClick={() => {
            find("");
            narrow(filter === "待校对" ? "全部" : "待校对");
          }}
        >
          待校对 {issues}
        </button>
        {pages > 1 ? (
          <ProofPager
            page={here}
            pages={pages}
            setPage={(value) => {
              setFollow(false);
              setPage(value);
            }}
          />
        ) : (
          <span title={shortcutText("⌘Enter 下一条 · ⇧⌘Enter 上一条")}>
            {shortcutText("⌘Enter 下一条")}
          </span>
        )}
      </div>
      {menu && (
        <LibraryMenu
          at={menu}
          close={() => setMenu(null)}
          label="字幕操作"
          actions={[
            { label: "预览两行排版", icon: WrapText, run: () => review("wrap") },
            {
              label: "开启有台词的字幕",
              icon: Captions,
              separator: true,
              disabled: !visible.some((row) => !row.enabled && row.count),
              run: () => updateVisibility(true),
            },
            {
              label: "关闭结果中的字幕",
              icon: CaptionsOff,
              disabled: !visible.some((row) => row.enabled),
              run: () => updateVisibility(false),
            },
          ]}
        />
      )}
      {importing && <SrtImport {...importing} close={() => setImporting(null)} />}
      {preview && <DialogueReview {...preview} close={() => setPreview(null)} />}
    </aside>
  );
}
