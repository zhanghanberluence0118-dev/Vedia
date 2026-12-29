import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Clapperboard,
  Copy,
  History,
  LocateFixed,
  ListFilter,
  FilePlus2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { requestDeleteShots, useWorkbenchCommand } from "../lib/commands";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Episode, Scene, Shot } from "../types/vedia";
import { DeferredDialog } from "./DeferredDialog";
import { hasBlockingModal } from "./Modal";
import { LibraryMenu, menuBelow, usePanelSize, type MenuPosition } from "./LibraryControls";
import { CARD_HEIGHT, SidebarShotCard, type ShotAction } from "./SidebarShotCard";
import { useShotReorder } from "./useShotReorder";
import "./sidebar.css";

const INSET = 8;
const HEADER = 42;
const PITCH = CARD_HEIGHT + 4;
const SECTION_GAP = 8;
const OVERSCAN = PITCH * 3;
const loadCuts = async () => ({ default: (await import("./EpisodeCuts")).EpisodeCuts });

type Section = Scene & { top: number; height: number; collapsed: boolean };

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
  folded: Set<string>,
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
              .normalize("NFKC")
              .toLocaleLowerCase(),
          );
        }
    return index;
  }, [activeEp, assetMap, textSearch]);

  return useMemo(() => {
    const sections: Section[] = [];
    const shown: Shot[] = [];
    const positions = new Map<string, { index: number; top: number; scene: Scene }>();
    let top = 0,
      ready = 0,
      total = 0;
    for (const scene of activeEp?.scenes ?? []) {
      const shots: Shot[] = [];
      const collapsed = !filtering && folded.has(scene.id);
      for (const shot of scene.shots) {
        total++;
        if (shot.active_picture_id) ready++;
        if (collapsed) continue;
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
        positions.set(shot.id, {
          scene,
          index: shown.length,
          top: top + HEADER + shots.length * PITCH,
        });
        shown.push(shot);
        shots.push(shot);
      }
      if (filtering && !shots.length) continue;
      const height = HEADER + shots.length * PITCH;
      sections.push({ ...scene, shots, top, height, collapsed });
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
  }, [activeEp, filter, keyword, text, address, filtering, folded]);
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
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (!editing && returnFocus.current) {
      button.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [editing]);
  if (!editing)
    return (
      <button
        ref={button}
        className="shot-name"
        onClick={() => {
          setEditing(true);
          onEdit?.(id);
        }}
        title={label}
      >
        <span className="truncate">{title}</span>
        <Pencil size={13} aria-hidden="true" />
      </button>
    );
  return (
    <input
      aria-label={label}
      autoFocus
      defaultValue={title}
      maxLength={80}
      className="shot-rename"
      data-document-input
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") e.currentTarget.value = title;
        returnFocus.current = true;
        e.currentTarget.blur();
      }}
      onBlur={(e) => {
        rename(id, e.currentTarget.value);
        setEditing(false);
        onEdit?.(null);
      }}
    />
  );
}

function EpisodeBar({ episodes, current }: { episodes: Episode[]; current: Episode }) {
  const { selectEpisode, addEpisode } = useWorkbenchStore.getState();
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const active = tabs.current?.querySelector<HTMLElement>("[aria-current]");
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current.id, current.title]);
  return (
    <div className="shot-episode-bar">
      <div className="shot-episodes" ref={tabs} aria-label="分集" role="group">
        {episodes.map((ep) =>
          ep.id === current.id ? (
            <span key={ep.id} aria-current="true">
              <SectionName id={ep.id} title={ep.title} label="重命名本集" />
            </span>
          ) : (
            <button
              key={ep.id}
              className="truncate"
              title={ep.title}
              onClick={() => selectEpisode(ep.id)}
            >
              {ep.title}
            </button>
          ),
        )}
      </div>
      {episodes.length > 2 && (
        <button
          className="lib-action"
          aria-label="切换分集"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => setMenu(menuBelow(e.currentTarget))}
        >
          <ChevronsUpDown size={15} />
        </button>
      )}
      {menu && (
        <LibraryMenu
          label="分集"
          at={menu}
          close={() => setMenu(null)}
          actions={episodes.map((ep) => ({
            label: ep.title,
            icon: ep.id === current.id ? Check : Clapperboard,
            run: () => selectEpisode(ep.id),
          }))}
        />
      )}
      <button className="lib-action" aria-label="新建一集" title="新建一集" onClick={addEpisode}>
        <FilePlus2 size={16} />
      </button>
    </div>
  );
}

export function ScriptSidebar() {
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);
  const selection = useWorkbenchStore((s) => s.selectedShotIds);
  const { addScene, addShot, selectShot, setSelectedShots } = useWorkbenchStore.getState();
  const activeEp =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  const assetMap = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);

  const serial = useWorkbenchStore((s) => s.documentSerial);
  const [cuts, setCuts] = useState<{ serial: number; episode: string } | null>(null);
  const cutsOpen = cuts?.serial === serial && cuts.episode === activeEp?.id;
  const cutsButton = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [folded, setFolded] = useState(() => new Set<string>());
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<(MenuPosition & { id: string }) | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const fromSearch = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const { height, width } = usePanelSize(list);
  const [origin, setOrigin] = useState(0);

  const keyword = query.trim().normalize("NFKC").toLocaleLowerCase();
  const { sections, shown, positions, totalHeight, ready, total, filtering } = useSidebarModel(
    activeEp,
    assetMap,
    keyword,
    filter,
    folded,
  );
  const selected = selectedShotId ? positions.get(selectedShotId) : undefined;
  const visibleIds = useMemo(() => selection.filter((id) => positions.has(id)), [selection, positions]);
  const selectedSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const reorder = useShotReorder(filtering, visibleIds);
  const virtual = shown.length + sections.length > 64;
  const previous = useRef(selectedShotId);

  function expose(id: string | null) {
    if (!folded.size || !id) return;
    const scene = activeEp?.scenes.find((sc) => folded.has(sc.id) && sc.shots.some((s) => s.id === id));
    if (scene)
      setFolded((old) => {
        const next = new Set(old);
        next.delete(scene.id);
        return next;
      });
  }
  function reset() {
    setQuery("");
    setFilter("all");
    fromSearch.current = null;
    expose(selectedShotId);
  }
  function find() {
    if (!search.current || useWorkbenchStore.getState().busyLabel || hasBlockingModal()) return;
    search.current.focus();
    search.current.select();
  }
  function openCuts(trigger?: HTMLElement) {
    const state = useWorkbenchStore.getState();
    if (activeEp && !state.busyLabel && !hasBlockingModal()) {
      const active = document.activeElement;
      returnTo.current =
        trigger ??
        (active instanceof HTMLElement && active !== document.body ? active : cutsButton.current);
      state.setIsPlaying(false);
      setCuts({ serial: state.documentSerial, episode: activeEp.id });
    }
  }
  function closeCuts() {
    setCuts(null);
  }
  useLayoutEffect(() => {
    // A delayed import must not open on a replacement project with the same IDs.
    if (cutsOpen) return;
    if (cuts) closeCuts();
    const trigger = returnTo.current;
    returnTo.current = null;
    if (!trigger || hasBlockingModal()) return;
    const target = [trigger, cutsButton.current].find(
      (el) => el?.getClientRects().length && !el.closest("[inert]"),
    );
    (target ?? document.querySelector<HTMLElement>('button[aria-controls="workspace-sidebar"]'))?.focus(
      {
        preventScroll: true,
      },
    );
  }, [cutsOpen, cuts]);
  function locate() {
    if (selected) reveal();
    else reset();
    list.current?.focus({ preventScroll: true });
  }
  useWorkbenchCommand("search-shots", find);
  useWorkbenchCommand("episode-cuts", openCuts);
  useWorkbenchCommand("locate-shot", locate);

  useEffect(() => {
    reset();
    setFolded(new Set());
    setMenu(null);
    function onFind(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.shiftKey ||
        !(e.metaKey || e.ctrlKey) ||
        e.code !== "KeyF" ||
        hasBlockingModal() ||
        useWorkbenchStore.getState().busyLabel
      )
        return;
      e.preventDefault();
      find();
    }
    window.addEventListener("keydown", onFind);
    return () => window.removeEventListener("keydown", onFind);
  }, [project.id, activeEp?.id]);

  useLayoutEffect(() => {
    // A jump from the timeline or review should reveal its destination. When
    // an edit drops a row out of a filter, keep the operator's filter intact.
    if (previous.current !== selectedShotId && selectedShotId && !selected) reset();
    previous.current = selectedShotId;
  }, [selectedShotId, selected]);

  function reveal() {
    const node = list.current;
    if (!node || !node.clientHeight) return;
    if (!selected) {
      if (filtering) node.scrollTop = 0;
    } else {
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

  // Selection-only gestures leave the program time intact. A search or folded
  // section must never add unseen shots to a Shift selection or a batch edit.
  const pick = useCallback(
    (id: string, mods: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }) => {
      const state = useWorkbenchStore.getState();
      const toggle = mods.ctrlKey || mods.metaKey;
      if (state.busyLabel) return;
      if ((filtering || folded.size) && (mods.shiftKey || toggle)) {
        const anchor = state.selectionAnchorId;
        const first = (anchor && positions.get(anchor)) || positions.get(id);
        const last = positions.get(id);
        if (!first || !last) return;
        if (mods.shiftKey) {
          const range = shown.slice(
            Math.min(first.index, last.index),
            Math.max(first.index, last.index) + 1,
          );
          setSelectedShots(
            [...(toggle ? visibleIds : []), ...range.map((s) => s.id)],
            id,
            shown[first.index].id,
          );
        } else {
          const ids = new Set(visibleIds);
          if (ids.delete(id) && ids.size) setSelectedShots([...ids]);
          else {
            ids.add(id);
            setSelectedShots([...ids], id);
          }
        }
      } else selectShot(id, !mods.shiftKey && !toggle, mods);
    },
    [filtering, folded, positions, shown, visibleIds, selectShot, setSelectedShots],
  );
  const clickRow = useCallback(
    (id: string, e: MouseEvent<HTMLElement>) => {
      list.current?.focus({ preventScroll: true });
      pick(id, e);
    },
    [pick],
  );
  const contextRow = useCallback((id: string, e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    if (list.current) setMenu({ id, x: e.clientX, y: e.clientY, trigger: list.current });
  }, []);

  const neighbors = useCallback(
    (id: string) => {
      if (filtering) return {};
      const ids = selectedSet.has(id) ? visibleIds : [id];
      const first = positions.get(ids[0]),
        last = positions.get(ids[ids.length - 1]);
      if (!first || !last || first.scene !== last.scene) return {};
      const before = shown[first.index - 1]?.id,
        after = shown[last.index + 1]?.id;
      return {
        up: before && positions.get(before)?.scene === first.scene ? before : undefined,
        down: after && positions.get(after)?.scene === last.scene ? after : undefined,
      };
    },
    [filtering, selectedSet, visibleIds, positions, shown],
  );
  const act = useCallback(
    (id: string, action: ShotAction) => {
      const state = useWorkbenchStore.getState();
      if (state.busyLabel || !positions.has(id)) return;
      list.current?.focus({ preventScroll: true });
      const ids = selectedSet.has(id) ? visibleIds : [id];
      if (action === "duplicate") state.duplicateShots(ids);
      else if (action === "delete") requestDeleteShots(ids);
      else {
        const target = neighbors(id)[action];
        if (!target) return;
        if (ids.length === 1) state.moveShot(id, action === "up" ? -1 : 1);
        else state.moveShots(ids, target, action === "up" ? "before" : "after");
      }
    },
    [selectedSet, visibleIds, positions, neighbors],
  );

  function navigate(e: ReactKeyboardEvent<HTMLInputElement | HTMLDivElement>, searching = false) {
    if (
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      useWorkbenchStore.getState().busyLabel ||
      hasBlockingModal()
    )
      return;
    if (!searching && e.target !== e.currentTarget) return;
    const control = e.ctrlKey || e.metaKey;
    if (!searching && !e.altKey && !e.shiftKey) {
      if (control && e.code === "KeyA") {
        e.preventDefault();
        setSelectedShots(shown.map((s) => s.id));
        return;
      }
      const copy = control && e.code === "KeyD";
      if (copy || (!control && (e.key === "Delete" || e.key === "Backspace"))) {
        e.preventDefault();
        if (!e.repeat && visibleIds.length) act(visibleIds[0], copy ? "duplicate" : "delete");
        return;
      }
    }
    if (control || (searching && (e.altKey || e.shiftKey))) return;
    if (
      !searching &&
      selectedShotId &&
      selected &&
      (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))
    ) {
      e.preventDefault();
      reveal();
      const row = list.current!.querySelector<HTMLElement>("[aria-current]") ?? list.current!;
      setMenu({ ...menuBelow(row), id: selectedShotId, trigger: list.current! });
      return;
    }
    if (e.altKey) {
      if (!searching && selectedShotId && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        act(selectedShotId, e.key === "ArrowUp" ? "up" : "down");
      }
      return;
    }
    if (e.key === "Escape") {
      if (searching || filtering || selection.length > 1) {
        e.preventDefault();
        e.stopPropagation();
        if (searching || filtering) reset();
        else if (selectedShotId) selectShot(selectedShotId, false);
        list.current?.focus({ preventScroll: true });
      }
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
    else pick(id, e);
  }

  if (!activeEp) return null;
  const menuCount = menu && selectedSet.has(menu.id) ? visibleIds.length : 1;
  const menuName = menuCount > 1 ? ` ${menuCount} 个镜头` : "镜头";
  return (
    <aside className="lib-panel shot-sidebar" aria-label="分镜">
      <div className="shot-head" data-active={filtering || undefined}>
        <h2 title={"已选画面 " + ready + " / " + total}>分镜</h2>
        {(totalHeight > height || folded.size > 0 || filtering) && (
          <button
            className="lib-action shot-locate"
            aria-label="定位当前镜头"
            title={`已选画面 ${ready} / ${total} · 定位当前镜头`}
            onClick={locate}
            disabled={!total}
          >
            <LocateFixed size={15} />
          </button>
        )}
        <div className="shot-find" data-expanded={!!query || undefined}>
          <Search size={15} />
          <input
            ref={search}
            type="text"
            aria-label="查找分镜"
            placeholder={width < 244 ? "搜索" : "搜索或 #镜号"}
            autoComplete="off"
            aria-keyshortcuts="Meta+F Control+F"
            title="搜索镜头、台词、批注、素材名或备注。用 #120 或 #3/5 定位，↑ ↓ 选镜。"
            value={query}
            onFocus={() => {
              fromSearch.current = null;
            }}
            onChange={(e) => {
              fromSearch.current = null;
              setQuery(e.target.value);
            }}
            onKeyDown={(e) => navigate(e, true)}
          />
          {query && (
            <button
              className="lib-action"
              title="清空搜索"
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="shot-filter" data-active={filter !== "all" || undefined}>
          <ListFilter size={16} />
          <select
            title="筛选镜头"
            aria-label="筛选镜头"
            value={filter}
            onChange={(e) => {
              fromSearch.current = null;
              setFilter(e.target.value);
            }}
          >
            <option value="all">全部</option>
            <option value="picture">缺画面</option>
            <option value="voice">待配音</option>
            <option value="star">有星标</option>
          </select>
        </div>
        <button
          className="lib-action"
          title="新建场次"
          aria-label="新建场次"
          onClick={() => {
            reset();
            addScene();
          }}
        >
          <Plus size={17} />
        </button>
      </div>
      {project.episodes.length > 1 && <EpisodeBar episodes={project.episodes} current={activeEp} />}
      {filtering && (
        <div className="shot-info">
          {filter !== "all" && (
            <strong>{{ picture: "缺画面", voice: "待配音", star: "有星标" }[filter]}</strong>
          )}
          <span role="status">{shown.length ? `找到 ${shown.length} 镜` : "没有匹配的镜头"}</span>
          <button
            className="lib-action"
            onClick={() => {
              reset();
              list.current?.focus({ preventScroll: true });
            }}
          >
            显示全部
          </button>
        </div>
      )}
      {visibleIds.length > 1 && (
        <div className="shot-info shot-selection">
          <span role="status">已选 {visibleIds.length} 镜</span>
          <button
            className="lib-action"
            title="取消多选"
            onClick={() => {
              selectShot(selectedShotId && selected ? selectedShotId : visibleIds[0], false);
              list.current?.focus({ preventScroll: true });
            }}
          >
            <X size={15} />
          </button>
          <button
            className="lib-action"
            aria-haspopup="menu"
            title="所选镜头操作"
            onClick={(e) => setMenu({ ...menuBelow(e.currentTarget), id: visibleIds[0] })}
          >
            <MoreHorizontal size={17} />
          </button>
        </div>
      )}
      <div
        data-sidebar-scroll
        ref={list}
        tabIndex={0}
        role="region"
        aria-label="分镜列表"
        aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Shift+F10"
        onKeyDown={(e) => navigate(e)}
        onScroll={
          virtual ? (e) => setOrigin(Math.floor(e.currentTarget.scrollTop / PITCH) * PITCH) : undefined
        }
        className="shot-scroll"
        {...reorder}
      >
        {!total && !sections.length && <p className="lib-empty">本集还没有镜头</p>}
        <div className="relative" style={{ height: totalHeight }}>
          {visible.map((scene) => {
            const offset = scene.top + HEADER;
            const first = virtual ? Math.max(0, Math.floor((start - offset) / PITCH)) : 0;
            const last = virtual ? Math.max(0, Math.ceil((end - offset) / PITCH)) : scene.shots.length;
            return (
              <div
                key={scene.id}
                className="shot-scene"
                style={{ top: scene.top, height: scene.height }}
              >
                <div className="shot-scene-heading" style={{ height: HEADER }}>
                  {!filtering && (
                    <button
                      className="lib-action"
                      aria-expanded={!scene.collapsed}
                      title={scene.collapsed ? "展开场次" : "收起场次"}
                      onClick={() =>
                        setFolded((old) => {
                          const next = new Set(old);
                          if (!next.delete(scene.id)) next.add(scene.id);
                          return next;
                        })
                      }
                    >
                      {scene.collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                    </button>
                  )}
                  <span className="scene-index" title="场次">
                    {String(scene.number).padStart(2, "0")}
                  </span>
                  <SectionName
                    id={scene.id}
                    title={scene.title}
                    label="重命名场次"
                    onEdit={setEditing}
                  />
                  <button
                    className="lib-action"
                    title="在此场新增镜头"
                    onClick={() => {
                      reset();
                      addShot(scene.id);
                    }}
                  >
                    <Plus size={16} />
                  </button>
                </div>
                {scene.shots.slice(first, last).map((shot, i) => {
                  const targets = neighbors(shot.id);
                  return (
                    <SidebarShotCard
                      key={shot.id}
                      shot={shot}
                      sceneNumber={scene.number}
                      assetMap={assetMap}
                      isSelected={shot.id === selectedShotId}
                      inSelection={selectedSet.has(shot.id)}
                      contextual={menu?.id === shot.id}
                      canMoveUp={!!targets.up}
                      canMoveDown={!!targets.down}
                      top={HEADER + (first + i) * PITCH}
                      onSelect={clickRow}
                      onMenu={contextRow}
                      onAction={act}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <div className="shot-footer">
        <button
          className="lib-action"
          ref={cutsButton}
          aria-haspopup="dialog"
          aria-expanded={cutsOpen}
          onClick={(event) => openCuts(event.currentTarget)}
        >
          <History size={15} />
          剪辑方案 {activeEp.cuts?.length ?? 0}
        </button>
        {project.episodes.length === 1 && <EpisodeBar episodes={project.episodes} current={activeEp} />}
      </div>
      {cutsOpen && (
        <DeferredDialog
          load={loadCuts}
          close={closeCuts}
          props={{ episode: activeEp, close: closeCuts, reset }}
        />
      )}
      {menu && positions.has(menu.id) && (
        <LibraryMenu
          label="镜头操作"
          at={menu}
          close={() => setMenu(null)}
          actions={[
            { label: "复制" + menuName, icon: Copy, run: () => act(menu.id, "duplicate") },
            {
              label: "上移" + menuName,
              icon: ArrowUp,
              hint: "⌥↑",
              disabled: !neighbors(menu.id).up,
              run: () => act(menu.id, "up"),
            },
            {
              label: "下移" + menuName,
              icon: ArrowDown,
              hint: "⌥↓",
              disabled: !neighbors(menu.id).down,
              run: () => act(menu.id, "down"),
            },
            {
              label: "删除" + menuName,
              icon: Trash2,
              separator: true,
              danger: true,
              run: () => act(menu.id, "delete"),
            },
          ]}
        />
      )}
    </aside>
  );
}
