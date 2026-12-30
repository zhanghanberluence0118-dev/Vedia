import { ChevronDown, Clapperboard, FilePlus2, Film, Plus, Rows3 } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { toPlayableUrl } from "../lib/api";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import {
  LibraryMenu,
  LibraryThumbnail,
  menuBelow,
  type MenuAction,
  type MenuPosition,
  usePanelSize,
} from "./LibraryControls";
import "../styles/reel.css";

// Both the episode picker and the reel work with identifiers. A rename or
// reorder does not move keyboard focus to a different scene.
export function EpisodePicker() {
  const project = useStore((s) => s.project);
  const episode =
    project.episodes.find((ep) => ep.id === project.active_episode_id) ?? project.episodes[0];
  const { selectEpisode, addEpisode } = useStore.getState();
  const [at, setAt] = useState<MenuPosition | null>(null);
  function choices(): MenuAction[] {
    return [
      ...project.episodes.map((ep) => ({
        label: "第 " + ep.number + " 集 · " + ep.title,
        icon: Clapperboard,
        hint: ep.id === episode?.id ? "当前" : undefined,
        run: () => selectEpisode(ep.id),
      })),
      { label: "新建一集", icon: FilePlus2, separator: true, run: addEpisode },
    ];
  }
  return (
    <>
      <button
        className="reel-episodes"
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label="选择分集"
        onClick={(e) => setAt(at ? null : menuBelow(e.currentTarget))}
      >
        <Clapperboard size={16} />
        <span>{episode?.title || "分集"}</span>
        <ChevronDown size={13} />
      </button>
      {at && <LibraryMenu at={at} label="选择分集" close={() => setAt(null)} actions={choices()} />}
    </>
  );
}

export function ShotStill({ shot }: { shot: AssembledShot }) {
  const source = shot.picture_asset;
  const image = source?.thumbnail_path || (source?.kind === "image" ? source.source_path : null);
  return <LibraryThumbnail url={toPlayableUrl(image)} fallback={<Film size={21} aria-hidden />} />;
}

export function ShotReel({ tools }: { tools: () => void }) {
  const project = useStore((s) => s.project);
  const selected = useStore((s) => s.selectedShotId);
  const group = useStore((s) => s.selectedShotIds);
  const busy = useStore((s) => !!s.busyLabel);
  const shots = assembleEpisode(project);
  const active = Math.max(
    0,
    shots.findIndex((s) => s.shot_id === selected),
  );
  const body = useRef<HTMLDivElement>(null);
  const viewport = usePanelSize(body);
  const [scroll, move] = useState(0);
  const count = shots.length;
  const pad = 8;
  const gap = viewport.width < 480 ? 8 : 14;
  const width = Math.max(60, Math.min(168, Math.floor(((viewport.height - 2 * pad) * 16) / 9)));
  const stride = width + gap;
  const length = Math.max(0, stride * count - gap + pad * 2);
  const inset = Math.max(0, (viewport.width - length) / 2) + pad;
  const first = Math.max(0, Math.min(count - 1, Math.floor(scroll / stride) - 3));
  const last = Math.min(count, first + Math.ceil(viewport.width / stride) + 7);
  const rows = Array.from({ length: last - first }, (_, i) => i + first);
  // Leave the active tab stop in the DOM if the user scrolls it out of view.
  if (count && (active < first || active >= last)) rows.push(active);
  const pending = useRef<string | null>(null);

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const left = active * stride + inset - pad;
    const right = left + width + 2 * pad;
    if (left < el.scrollLeft || right > el.scrollLeft + viewport.width)
      el.scrollLeft = Math.max(0, (left + right - viewport.width) / 2);
    move(el.scrollLeft);
    if (pending.current && pending.current === selected) {
      el.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
      pending.current = null;
    }
  }, [active, selected, stride, viewport.width, inset, width]);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    function scrollReel(e: WheelEvent) {
      if (!el || e.deltaX || e.ctrlKey || e.metaKey || !e.deltaY || el.scrollWidth <= el.clientWidth)
        return;
      el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? el.clientWidth : 1);
      e.preventDefault();
    }
    el.addEventListener("wheel", scrollReel, { passive: false });
    return () => el.removeEventListener("wheel", scrollReel);
  }, []);
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || busy)
      return;
    const index =
      e.key === "ArrowRight"
        ? active + 1
        : e.key === "ArrowLeft"
          ? active - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? count - 1
              : null;
    if (index == null) return;
    e.preventDefault();
    e.stopPropagation();
    const next = shots[index];
    if (!next || index === active) return;
    pending.current = next.shot_id;
    useStore.getState().selectShot(next.shot_id, !e.shiftKey, { shiftKey: e.shiftKey });
  }
  function add() {
    const episode = project.episodes.find((ep) => ep.id === project.active_episode_id);
    const scene = shots[active]?.scene_id ?? episode?.scenes[0]?.id;
    const s = useStore.getState();
    if (scene) s.addShot(scene);
    else s.addScene();
  }
  return (
    <nav className="shot-reel" aria-label="选片镜头条">
      <div className="reel-left">
        <EpisodePicker />
      </div>
      <div
        className="reel-viewport"
        ref={body}
        onKeyDown={navigate}
        onScroll={(e) => move(e.currentTarget.scrollLeft)}
      >
        {count > 0 ? (
          <div className="reel-track" style={{ width: Math.max(length, viewport.width) }}>
            {rows.map((i) => {
              const shot = shots[i];
              const live = i === active;
              const number = String(i + 1).padStart(2, "0");
              return (
                <button
                  key={shot.shot_id}
                  data-shot-drop={shot.shot_id}
                  data-chosen={group.includes(shot.shot_id) || undefined}
                  aria-label={number + " " + shot.title}
                  title={shot.title + " · " + formatTimecode(shot.duration_us)}
                  aria-current={live ? "true" : undefined}
                  tabIndex={live ? 0 : -1}
                  className="reel-shot"
                  style={{ left: inset + i * stride, width }}
                  onClick={(e) => {
                    const modifier = e.ctrlKey || e.metaKey || e.shiftKey;
                    useStore.getState().selectShot(shot.shot_id, !modifier, e);
                  }}
                  disabled={busy}
                >
                  <ShotStill shot={shot} />
                  <span>{number}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <button className="vd-button" onClick={add}>
            <Plus size={16} />
            开始分镜
          </button>
        )}
      </div>
      <div className="reel-right">
        <button
          className="vd-icon"
          title="在当前场次末尾添加镜头"
          aria-label="添加新镜头"
          onClick={add}
          disabled={busy}
        >
          <Plus size={18} />
        </button>
        <button className="vd-icon" title="展开完整时间线" aria-label="展开完整时间线" onClick={tools}>
          <Rows3 size={17} />
        </button>
      </div>
    </nav>
  );
}
