import { EpisodeCuts } from "./EpisodeCuts";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { History, LocateFixed, Pencil, Plus, Search, X } from "lucide-react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Episode, Scene, Shot } from "../types/vedia";
import { CARD_HEIGHT, SidebarShotCard } from "./SidebarShotCard";

const INSET = 8;
const HEADER = 28;
const PITCH = CARD_HEIGHT + 4;
const SECTION_GAP = 12;
const OVERSCAN = PITCH * 3;

type Section = Scene & { top: number; height: number };

// A scene can span hundreds of screens. Find the first one intersecting the
// buffered viewport, then slice each intersecting scene by its own card indices.
function visibleSections(sections: Section[], start: number, end: number, editing: string | null) {
  let low = 0,
    high = sections.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (sections[mid].top + sections[mid].height < start) low = mid + 1;
    else high = mid;
  }
  const visible: Section[] = [];
  for (let i = low; i < sections.length && sections[i].top < end; i++) visible.push(sections[i]);
  // Don't discard a scene name being typed if the editor scrolls away.
  if (editing && !visible.some((s) => s.id === editing)) {
    const pinned = sections.find((s) => s.id === editing);
    if (pinned) visible.push(pinned);
  }
  return visible;
}

function useSidebarModel(
  activeEp: Episode | undefined,
  assetMap: Map<string, Asset>,
  keyword: string,
  filter: string,
) {
  const filtering = !!keyword || filter !== "all";
  const address = useMemo(() => /^#(\d+)(?:\/(\d+))?$/.exec(keyword), [keyword]);
  const textSearch = !!keyword && !address;
  // Index only while searching. Typing, scrolling and switching shots reuse it.
  const text = useMemo(() => {
    const index = new Map<string, string>();
    if (textSearch)
      for (const scene of activeEp?.scenes ?? [])
        for (const shot of scene.shots) {
          index.set(
            shot.id,
            [
              scene.title,
              shot.title,
              shot.dialogue_text,
              shot.picture_description,
              ...(shot.review_marks ?? []).map((mark) => mark.text),
              ...[...shot.picture_takes, ...shot.voice_takes].flatMap((t) => [
                t.note,
                t.label,
                assetMap.get(t.asset_id)?.file_name,
              ]),
            ]
              .join("\n")
              .toLocaleLowerCase(),
          );
        }
    return index;
  }, [activeEp, assetMap, textSearch]);

  return useMemo(() => {
    const sections: Section[] = [];
    const shown: Shot[] = [];
    const positions = new Map<string, { index: number; top: number }>();
    let top = 0,
      ready = 0,
      total = 0;
    for (const scene of activeEp?.scenes ?? []) {
      const shots: Shot[] = [];
      for (const shot of scene.shots) {
        total++;
        if (shot.active_picture_id) ready++;
        if (filter === "picture" && shot.active_picture_id) continue;
        if (filter === "voice" && (!shot.dialogue_text.trim() || shot.active_voice_id)) continue;
        if (
          filter === "star" &&
          ![...shot.picture_takes, ...shot.voice_takes].some((t) => t.rating === "starred")
        )
          continue;
        if (address) {
          if (
            address[2]
              ? scene.number !== Number(address[1]) || shot.number !== Number(address[2])
              : total !== Number(address[1])
          )
            continue;
        } else if (keyword && !text.get(shot.id)?.includes(keyword)) continue;
        positions.set(shot.id, { index: shown.length, top: top + HEADER + shots.length * PITCH });
        shown.push(shot);
        shots.push(shot);
      }
      if (filtering && !shots.length) continue;
      const height = HEADER + shots.length * PITCH - 4;
      sections.push({ ...scene, shots, top, height });
      top += height + SECTION_GAP;
    }
    return {
      sections,
      shown,
      positions,
      ready,
      total,
      totalHeight: Math.max(0, top - SECTION_GAP),
      filtering,
    };
  }, [activeEp, filter, keyword, text, address, filtering]);
}

function SectionName({
  id,
  title,
  label,
  onEdit,
}: {
  id: string;
  title: string;
  label: string;
  onEdit?: (id: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const rename = useWorkbenchStore((s) => s.renameSection);
  if (!editing)
    return (
      <button
        className="flex items-center gap-1 min-w-0 text-[11px] text-slate-300 hover:text-white"
        onClick={() => {
          setEditing(true);
          onEdit?.(id);
        }}
        title={label}
      >
        <span className="truncate">{title}</span>
        <Pencil size={11} className="shrink-0" />
      </button>
    );
  return (
    <input
      aria-label={label}
      autoFocus
      defaultValue={title}
      maxLength={80}
      className="bg-surface-950 text-xs p-1 min-w-0 flex-1 rounded"
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = title;
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        rename(id, e.currentTarget.value);
        setEditing(false);
        onEdit?.(null);
      }}
    />
  );
}

export function ScriptSidebar() {
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);
  const selectShot = useWorkbenchStore((s) => s.selectShot);
  const addEpisode = useWorkbenchStore((s) => s.addEpisode);
  const selectEpisode = useWorkbenchStore((s) => s.selectEpisode);
  const addScene = useWorkbenchStore((s) => s.addScene);
  const addShot = useWorkbenchStore((s) => s.addShot);
  const activeEp =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  const assetMap = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);

  const [cutsOpen, setCutsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const reset = () => {
    setQuery("");
    setFilter("all");
    fromSearch.current = null;
  };
  const search = useRef<HTMLInputElement>(null);
  const fromSearch = useRef<string | null>(null);
  useEffect(() => {
    reset();
    const onFind = (e: KeyboardEvent) => {
      if (
        !e.defaultPrevented &&
        !e.isComposing &&
        !e.altKey &&
        !e.shiftKey &&
        !useWorkbenchStore.getState().busyLabel &&
        (e.metaKey || e.ctrlKey) &&
        e.code === "KeyF" &&
        !document.querySelector('dialog[open], [role="dialog"]')
      ) {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener("keydown", onFind);
    return () => window.removeEventListener("keydown", onFind);
  }, [project.id, activeEp?.id]);
  const keyword = query.trim().toLocaleLowerCase();
  const { sections, shown, positions, totalHeight, ready, total, filtering } = useSidebarModel(
    activeEp,
    assetMap,
    keyword,
    filter,
  );
  const [editing, setEditing] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [origin, setOrigin] = useState(0);
  const [height, setHeight] = useState(0);
  const virtual = shown.length + sections.length > 64;
  const selected = selectedShotId ? positions.get(selectedShotId) : undefined;
  const previous = useRef(selectedShotId);
  useLayoutEffect(() => {
    // A timeline or review jump may land outside a filter. Keep the filter
    // intact when editing metadata merely removes the current card from it.
    if (previous.current !== selectedShotId && selectedShotId && filtering && !selected) reset();
    previous.current = selectedShotId;
  }, [selectedShotId, filtering, selected]);

  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const measure = () => setHeight(node.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeEp?.id]);

  function reveal() {
    const node = list.current;
    if (!node) return;
    if (!selected) node.scrollTop = 0;
    else if (!virtual)
      node.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    else {
      // Reserve space for the sticky scene name even on an upward jump.
      const y = selected.top + INSET;
      const available = node.clientHeight;
      if (y < node.scrollTop + HEADER || available < HEADER + CARD_HEIGHT + INSET)
        node.scrollTop = y - HEADER - INSET;
      else if (y + CARD_HEIGHT > node.scrollTop + available)
        node.scrollTop = y + CARD_HEIGHT + INSET - available;
    }
    setOrigin(Math.floor(node.scrollTop / PITCH) * PITCH);
  }
  useLayoutEffect(reveal, [
    activeEp?.id,
    selectedShotId,
    selected?.top,
    virtual,
    keyword,
    filter,
    height,
  ]);

  const start = origin - INSET - OVERSCAN;
  const end = origin + height - INSET + OVERSCAN + PITCH;
  const visible = virtual ? visibleSections(sections, start, end, editing) : sections;
  function navigate(e: ReactKeyboardEvent<HTMLInputElement | HTMLDivElement>, searching = false) {
    if (
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      e.altKey ||
      e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      useWorkbenchStore.getState().busyLabel ||
      document.querySelector('dialog[open], [role="dialog"]')
    )
      return;
    if (!searching && e.target !== e.currentTarget) return;
    if (e.key === "Escape" && (searching || filtering)) {
      if (searching) e.preventDefault();
      reset();
      if (searching) e.currentTarget.blur();
      return;
    }
    if (!shown.length) return;
    if (e.key === "Enter" && searching) {
      e.preventDefault();
      const match =
        fromSearch.current && positions.has(fromSearch.current) ? fromSearch.current : shown[0].id;
      selectShot(match);
      list.current?.focus({ preventScroll: true });
      if (match === selectedShotId) reveal();
      return;
    }
    const step = Math.max(1, Math.floor((height - HEADER) / PITCH));
    const delta =
      e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowUp"
          ? -1
          : e.key === "PageDown"
            ? step
            : e.key === "PageUp"
              ? -step
              : 0;
    if (!delta) return;
    e.preventDefault();
    const current = searching && fromSearch.current !== selectedShotId ? undefined : selected?.index;
    const next =
      current == null
        ? delta > 0
          ? 0
          : shown.length - 1
        : Math.max(0, Math.min(shown.length - 1, current + delta));
    const id = shown[next].id;
    if (searching) fromSearch.current = id;
    if (id === selectedShotId) reveal();
    else selectShot(id);
  }

  if (!activeEp) return null;
  return (
    <aside className="w-64 bg-surface-900 border-r border-surface-700/80 flex flex-col shrink-0 select-none">
      {/* Episode tabs */}
      <div className="p-2 border-b border-surface-700/80 flex items-center gap-1.5 overflow-x-auto">
        {project.episodes.map((ep) => {
          const active = ep.id === activeEp.id;
          return (
            <button
              key={ep.id}
              onClick={() => selectEpisode(ep.id)}
              className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap transition ${
                active
                  ? "bg-indigo-600 text-white"
                  : "bg-surface-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {ep.title}
            </button>
          );
        })}
        <button
          onClick={addEpisode}
          className="p-1 rounded bg-surface-800 hover:bg-surface-700 text-slate-400 hover:text-white transition shrink-0"
          title="新建一集"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="p-2 space-y-2 border-b border-surface-800">
        <div className="flex items-center justify-between gap-2">
          <SectionName key={activeEp.id} id={activeEp.id} title={activeEp.title} label="重命名本集" />
          <span className="text-[10px] text-slate-400 shrink-0 tabular-nums flex items-center gap-1">
            已选画面 {ready} / {total}
            {total > 64 && selectedShotId && (
              <button
                title="定位当前镜头"
                aria-label="定位当前镜头"
                className="p-0.5 text-indigo-300 hover:text-white"
                onClick={() => {
                  if (selected) reveal();
                  else reset();
                  list.current?.focus({ preventScroll: true });
                }}
              >
                <LocateFixed size={13} />
              </button>
            )}
          </span>
        </div>
        <div className="h-1 rounded bg-surface-700 overflow-hidden">
          <div
            className="bg-indigo-400 h-full"
            style={{ width: (100 * ready) / Math.max(1, total) + "%" }}
          />
        </div>
        <div className="flex gap-1 text-xs">
          <div className="flex flex-1 min-w-0 items-center px-1.5 gap-1 rounded border border-surface-700 bg-surface-950 focus-within:border-indigo-400">
            <Search size={13} className="text-slate-400 shrink-0" />
            <input
              ref={search}
              type="text"
              aria-label="查找分镜"
              placeholder={total > 64 ? "搜索或 #镜号" : "搜索镜头、台词…"}
              title="搜索镜头、台词、批注、素材名或备注。用 #120 或 #3/5 定位，↑ ↓ 选镜。"
              value={query}
              onFocus={() => {
                fromSearch.current = null;
              }}
              onChange={(e) => {
                fromSearch.current = null;
                setQuery(e.target.value);
              }}
              className="bg-transparent min-w-0 w-full outline-none py-1.5"
              onKeyDown={(e) => navigate(e, true)}
            />
            {query && (
              <button onClick={() => setQuery("")} title="清空搜索">
                <X size={12} />
              </button>
            )}
          </div>
          <select
            aria-label="筛选镜头"
            className="bg-surface-800 rounded px-1"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">全部</option>
            <option value="picture">缺画面</option>
            <option value="voice">待配音</option>
            <option value="star">有星标</option>
          </select>
        </div>
        {filtering && (
          <div className="flex justify-between text-[11px] text-slate-400">
            <span role="status">{shown.length ? `找到 ${shown.length} 镜` : "没有匹配的镜头"}</span>
            <button
              className="text-indigo-300"
              onClick={() => {
                reset();
                list.current?.focus({ preventScroll: true });
              }}
            >
              显示全部
            </button>
          </div>
        )}
      </div>
      <div
        data-sidebar-scroll
        ref={list}
        tabIndex={0}
        role="region"
        aria-label="分镜列表"
        aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown"
        onKeyDown={(e) => navigate(e)}
        onScroll={
          virtual ? (e) => setOrigin(Math.floor(e.currentTarget.scrollTop / PITCH) * PITCH) : undefined
        }
        className="flex-1 min-h-0 overflow-y-auto p-2 [overflow-anchor:none] focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-indigo-400"
      >
        <div
          className={virtual ? "relative" : "space-y-3"}
          style={virtual ? { height: totalHeight } : undefined}
        >
          {visible.map((scene) => {
            const offset = scene.top + HEADER;
            const first = virtual ? Math.max(0, Math.floor((start - offset) / PITCH)) : 0;
            const last = virtual ? Math.max(0, Math.ceil((end - offset) / PITCH)) : scene.shots.length;
            return (
              <div
                key={scene.id}
                className={virtual ? "absolute inset-x-0" : "space-y-1.5"}
                style={virtual ? { top: scene.top, height: scene.height } : undefined}
              >
                <div
                  className={`flex items-center justify-between px-1 ${virtual ? "sticky top-0 z-10 bg-surface-900 h-6" : ""}`}
                >
                  <SectionName
                    id={scene.id}
                    title={scene.title}
                    label="重命名场次"
                    onEdit={setEditing}
                  />
                  <button
                    onClick={() => {
                      reset();
                      addShot(scene.id);
                    }}
                    className="shrink-0 flex items-center gap-0.5 text-[11px] text-indigo-400 hover:text-indigo-300 transition"
                    title="在此场新增镜头"
                  >
                    <Plus className="w-3 h-3" />
                    加镜头
                  </button>
                </div>
                <div className={virtual ? undefined : "space-y-1"}>
                  {scene.shots.slice(first, last).map((shot, i) => (
                    <SidebarShotCard
                      key={shot.id}
                      shot={shot}
                      sceneNumber={scene.number}
                      assetMap={assetMap}
                      isSelected={shot.id === selectedShotId}
                      canMoveUp={!filtering && first + i > 0}
                      canMoveDown={!filtering && first + i < scene.shots.length - 1}
                      top={virtual ? HEADER + (first + i) * PITCH : undefined}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {cutsOpen && (
        <EpisodeCuts
          key={activeEp.id}
          episode={activeEp}
          close={() => setCutsOpen(false)}
          reset={reset}
        />
      )}
      <div className="grid grid-cols-2 gap-1.5 p-2 border-t border-surface-700/80">
        <button
          onClick={() => {
            useWorkbenchStore.getState().setIsPlaying(false);
            setCutsOpen(true);
          }}
          className="flex items-center justify-center gap-1 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-xs"
        >
          <History size={13} />
          剪辑方案 {activeEp.cuts?.length ?? 0}
        </button>
        <button
          onClick={() => {
            reset();
            addScene();
          }}
          className="w-full py-1.5 rounded-md bg-surface-800 hover:bg-surface-700 text-xs text-slate-300 flex items-center justify-center gap-1 transition"
        >
          <Plus className="w-3.5 h-3.5" />
          新建场次
        </button>
      </div>
    </aside>
  );
}
