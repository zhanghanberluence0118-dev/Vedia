import { ChevronDown, Music2, Plus, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { toPlayableUrl } from "../lib/api";
import { musicDuration, ramps, type Ramps } from "../lib/audio";
import { formatTimecode, frameUs, nearestFrame } from "../lib/time";
import { episodeLength } from "../lib/transport";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, AssembledShot, BgmClip } from "../types/vedia";
import { hasBlockingModal } from "./Modal";
import type { TimelineGesture } from "./useTimelineDrag";
import { MusicTiming } from "./MusicTiming";
import { LEAD, type TimelineView } from "./useTimelineView";

export function Wave({
  asset,
  start,
  duration,
  fade,
}: {
  asset?: Asset | null;
  start: number;
  duration: number;
  fade?: Ramps;
}) {
  const url = toPlayableUrl(asset?.thumbnail_path);
  if (!url || !asset || duration <= 0) return null;
  const { head, tail } = ramps(fade ?? {}, duration);
  const a = (100 * head) / duration + "%";
  const b = 100 - (100 * tail) / duration + "%";
  return (
    <span
      className="vtl-wave"
      style={{
        clipPath:
          head || tail
            ? "polygon(0 50%, " + a + " 0, " + b + " 0, 100% 50%, " + b + " 100%, " + a + " 100%)"
            : undefined,
      }}
    >
      <img
        alt=""
        loading="lazy"
        src={url}
        draggable={false}
        style={{
          left: (-100 * start) / duration + "%",
          width: (100 * asset.duration_us) / duration + "%",
        }}
      />
    </span>
  );
}

export interface MusicChoice {
  id: string;
  anchor?: HTMLElement;
  x?: number;
}

interface MusicProps {
  choice: MusicChoice;
  tracks: BgmClip[];
  choose: (choice: MusicChoice) => void;
  busy: boolean;
  addMusic: () => void;
}

export function MusicRail({ choice, tracks, choose, busy, addMusic }: MusicProps) {
  return (
    <div>
      <Music2 size={16} />
      {tracks.length > 1 ? (
        <button
          className="vtl-music-choice"
          title={"选择并调节配乐 · 共 " + tracks.length + " 条"}
          aria-label="选择并调节配乐"
          aria-expanded={!!choice.anchor}
          disabled={busy}
          onClick={(e) =>
            choose({ id: choice.id, anchor: choice.anchor ? undefined : e.currentTarget })
          }
        >
          配乐
          <ChevronDown size={14} />
        </button>
      ) : (
        <span>配乐</span>
      )}
      {!!tracks.length && (
        <button
          className="vd-icon"
          title="添加配乐"
          aria-label="添加配乐"
          disabled={busy}
          onClick={addMusic}
        >
          <Plus size={16} />
        </button>
      )}
    </div>
  );
}

function MusicControls({
  choice,
  tracks,
  choose,
  asset,
  music,
  shots,
  total,
  busy,
}: MusicProps & { asset?: Asset; music: BgmClip; shots: AssembledShot[]; total: number }) {
  const { updateBgm, deleteBgm } = useWorkbenchStore.getState();
  const { anchor, x } = choice;
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const el = box.current!;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const center = x ?? rect.left + rect.width / 2;
      el.style.left =
        Math.max(8, Math.min(center - el.offsetWidth / 2, innerWidth - el.offsetWidth - 8)) + "px";
      el.style.top = Math.max(8, rect.top - el.offsetHeight - 8) + "px";
    };
    place();
    el.querySelector("select")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (
        hasBlockingModal() ||
        !(event.target instanceof Node) ||
        (event.target instanceof Element && event.target.closest(".vtl-music-choice")) ||
        el.contains(event.target) ||
        anchor.contains(event.target)
      )
        return;
      choose({ id: choice.id });
    };
    const resize = new ResizeObserver(place);
    resize.observe(el);
    window.addEventListener("resize", place);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    window.addEventListener("scroll", outside, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("scroll", outside, true);
    };
  }, [anchor, x, choice.id, choose]);

  function close() {
    choose({ id: music.id });
    anchor?.focus({ preventScroll: true });
  }
  return (
    <div
      role="group"
      ref={box}
      className={"vtl-music-tools" + (anchor ? " is-floating vd-glass" : "")}
      aria-label={"调节配乐 " + music.label}
      onKeyDown={(e) => {
        if (anchor && e.key === "Escape" && !hasBlockingModal()) {
          e.preventDefault();
          close();
        }
        if (e.key === "Delete" || e.key === "Backspace") e.stopPropagation();
      }}
    >
      <select
        aria-label="选择要调节的配乐"
        title={music.label}
        value={music.id}
        disabled={busy}
        onChange={(e) => choose({ ...choice, id: e.target.value })}
      >
        {tracks.map((clip) => (
          <option key={clip.id} value={clip.id}>
            {clip.label}
          </option>
        ))}
      </select>
      <button
        className="vd-icon"
        title="静音/取消静音"
        aria-label="配乐静音"
        aria-pressed={music.muted}
        disabled={busy}
        onClick={() => updateBgm(music.id, { muted: !music.muted })}
      >
        {music.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
      </button>
      <input
        type="range"
        aria-label="配乐音量"
        aria-valuetext={Math.round(music.volume * 100) + "%"}
        min="0"
        max="2"
        step="0.01"
        disabled={busy}
        value={music.volume}
        onChange={(e) => updateBgm(music.id, { volume: e.target.valueAsNumber })}
      />
      <button
        className="vtl-volume"
        title="恢复配乐音量至 100%"
        disabled={busy}
        onClick={() => {
          if (music.volume !== 1) updateBgm(music.id, { volume: 1 });
        }}
      >
        {Math.round(music.volume * 100)}%
      </button>
      {asset && <MusicTiming key={music.id} clip={music} asset={asset} total={total} shots={shots} />}
      <button
        className="vd-icon"
        title="删除配乐"
        aria-label="删除配乐"
        disabled={busy}
        onClick={() => {
          if (anchor) close();
          deleteBgm(music.id);
        }}
      >
        <Trash2 size={15} />
      </button>
      {anchor && (
        <button className="vd-icon" aria-label="收起配乐工具" onClick={close}>
          <X size={15} />
        </button>
      )}
    </div>
  );
}

export function TimelineMusic(
  props: MusicProps & {
    shots: AssembledShot[];
    view: TimelineView;
    gesture: TimelineGesture;
  },
) {
  const { shots, view, gesture, tracks, choice, choose, addMusic, busy } = props;
  const assets = useWorkbenchStore((s) => s.project.assets);
  const sources = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const total = episodeLength(shots);
  const music = tracks.find((t) => t.id === choice.id) ?? tracks[0];
  const multi = tracks.length > 1;
  const drag = gesture.drag?.kind === "music" ? gesture.drag : null;
  const stack = useRef<HTMLDivElement>(null);
  const dragId = drag?.clip.id;
  useLayoutEffect(() => {
    if ((dragId && dragId !== choice.id) || (choice.anchor && (dragId || !choice.anchor.isConnected))) {
      choose({ id: dragId ?? "" });
      return;
    }
    const el = stack.current;
    if (!el || choice.anchor || !choice.id) return;
    const index = tracks.findIndex((t) => t.id === choice.id);
    const row = el.children[index] as HTMLElement | undefined;
    if (!row) return;
    if (row.offsetTop < el.scrollTop) el.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = row.offsetTop + row.offsetHeight - el.clientHeight;
  }, [choice, choose, tracks, dragId]);
  function nudge(e: KeyboardEvent, clip: BgmClip) {
    // Never send a deletion meant for a focused sound to the shot list.
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    if (busy || !total) return;
    const state = useWorkbenchStore.getState();
    const frame = frameUs(state.project.settings.fps);
    const delta = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1);
    const index = Math.min(
      nearestFrame(total, frame) - 1,
      nearestFrame(clip.timeline_start_us, frame) + delta,
    );
    const at = Math.max(0, Math.round(index * frame));
    if (at === clip.timeline_start_us) return;
    state.setIsPlaying(false);
    state.updateBgm(clip.id, { timeline_start_us: at });
  }

  return (
    <>
      <div ref={stack} className={"vtl-lane vtl-music" + (multi ? " is-stacked" : "")}>
        {tracks.map((clip) => {
          const moving = clip === drag?.clip;
          const start = moving ? drag.time : clip.timeline_start_us;
          const length = musicDuration(moving ? { ...clip, timeline_start_us: start } : clip, total);
          const width = view.px(length);
          const muted = clip.muted;
          return (
            <div key={clip.id} className="vtl-music-row">
              <button
                className="vtl-music-clip"
                data-muted={muted || undefined}
                data-active={moving || (choice.anchor && music === clip) || undefined}
                aria-label={"配乐片段 " + clip.label}
                aria-expanded={!!choice.anchor && music === clip}
                title={
                  clip.label +
                  " · " +
                  formatTimecode(start) +
                  " · " +
                  (muted ? "静音" : Math.round(clip.volume * 100) + "%") +
                  " · 拖动调整起点"
                }
                style={
                  length ? { left: LEAD + view.px(start), width: Math.max(2, width) } : { left: LEAD }
                }
                onPointerDown={(e) => gesture.begin(e, { kind: "music", clip })}
                onKeyDown={(e) => nudge(e, clip)}
                onClick={(e) => {
                  if (!busy)
                    choose(
                      choice.anchor === e.currentTarget
                        ? { id: clip.id }
                        : { id: clip.id, anchor: e.currentTarget, x: e.detail ? e.clientX : undefined },
                    );
                }}
              >
                <Wave
                  asset={sources.get(clip.asset_id)}
                  start={clip.trim_in_us}
                  duration={length}
                  fade={clip}
                />
                {multi && (width >= 52 || !length) && (
                  <span className="vtl-gain">
                    {muted && <VolumeX size={13} />}
                    {!length && "片尾外 · "}
                    {clip.label}
                  </span>
                )}
              </button>
            </div>
          );
        })}
        {!music && (
          <button className="vtl-add" onClick={addMusic} disabled={busy}>
            <Plus size={14} />
            添加配乐
          </button>
        )}
        {music && !multi && !choice.anchor && (
          <MusicControls
            {...props}
            choice={{ id: music.id }}
            total={total}
            music={music}
            asset={sources.get(music.asset_id)}
          />
        )}
      </div>
      {music && choice.anchor && !drag && (
        <MusicControls {...props} total={total} music={music} asset={sources.get(music.asset_id)} />
      )}
    </>
  );
}
