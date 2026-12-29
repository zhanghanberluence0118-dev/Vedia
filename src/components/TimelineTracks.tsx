import { ImageOff, Video, VolumeX } from "lucide-react";
import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { toPlayableUrl } from "../lib/api";
import { sampleSheet } from "../lib/sampleMedia";
import { formatSec, formatTimecode } from "../lib/time";
import { shotAt, type trackWindow, type TrimEdge } from "../lib/timeline";
import { episodeLength } from "../lib/transport";
import type { AssembledShot } from "../types/vedia";
import { Filmstrip } from "./Filmstrip";
import { LibraryThumbnail } from "./LibraryControls";
import { Wave } from "./TimelineMusic";
import type { TimelineGesture } from "./useTimelineDrag";
import { LEAD, type TimelineView } from "./useTimelineView";

interface Tracks {
  shots: AssembledShot[];
  view: TimelineView;
  gesture: TimelineGesture;
  span: ReturnType<typeof trackWindow>;
  selected: ReadonlySet<string>;
  primary: string | null;
  film: boolean | null;
  hasVoice: boolean;
  pick: (shot: AssembledShot, e: MouseEvent) => void;
  menu: (shot: AssembledShot, e: MouseEvent<HTMLElement>) => void;
  children: ReactNode;
}

type Lane = "picture" | "voice" | "subtitle";

function voiceDuration(shot: AssembledShot, length = shot.duration_us) {
  const take = shot.voice_take;
  return take ? Math.min(length, take.trim_out_us - take.trim_in_us) : 0;
}

function Overview({ lane, tracks }: { lane: Lane; tracks: Tracks }) {
  const { view, span, shots, selected, pick, menu, primary } = tracks;
  const { first, last, start, end } = span;
  const { px, zoom } = view;
  const canvas = useRef<HTMLCanvasElement>(null);
  const name = lane === "picture" ? "画面" : lane === "voice" ? "配音" : "字幕";
  // Rendering thousands of subpixel clips as buttons would produce overlapping
  // targets and inaudible screen-reader output. Keep original timings for hits.
  useLayoutEffect(() => {
    const el = canvas.current!;
    function draw() {
      const scale = window.devicePixelRatio || 1;
      const width = el.clientWidth,
        height = el.clientHeight;
      el.width = Math.ceil(width * scale);
      el.height = Math.ceil(height * scale);
      const ctx = el.getContext("2d");
      if (!ctx) return;
      ctx.scale(scale, scale);
      const highlights = [];
      const style = getComputedStyle(el);
      const base = style.getPropertyValue("--vtl-" + lane);
      const accent = style.getPropertyValue("--vtl-selection");
      for (let i = first; i <= last; i++) {
        const shot = shots[i];
        if (lane === "subtitle" && (!shot.subtitle_enabled || !shot.dialogue_text)) continue;
        const duration = lane === "voice" ? voiceDuration(shot) : shot.duration_us;
        if (!duration) continue;
        const x = px(shot.timeline_start_us) - start;
        const w = px(duration);
        ctx.fillStyle = base;
        ctx.globalAlpha = lane === "picture" && !shot.picture_take ? 0.45 : 1;
        ctx.fillRect(x, 0, Math.max(1, w - (w > 3 ? 1 : 0)), height);
        if (selected.has(shot.shot_id)) highlights.push({ x, w });
      }
      ctx.globalAlpha = 1;
      ctx.lineWidth = 2;
      ctx.fillStyle = ctx.strokeStyle = accent;
      for (const { x, w } of highlights) {
        if (w < 6) ctx.fillRect(x, 0, Math.max(2, w), height);
        else ctx.strokeRect(x + 1, 1, w - 2, height - 2);
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    draw();
    return () => observer.disconnect();
  }, [lane, first, last, start, end, px, shots, selected]);

  function hit(e: MouseEvent) {
    if (!e.detail) return shots.find((s) => s.shot_id === primary) ?? shots[first];
    const rect = e.currentTarget.getBoundingClientRect();
    return shots[shotAt(shots, ((e.clientX - rect.left + start) * 1e6) / zoom)];
  }

  return (
    <button
      className="vtl-overview"
      aria-label={"整集" + name + "概览"}
      title="单击选镜，双击放大"
      tabIndex={lane === "picture" ? 0 : -1}
      style={{ left: LEAD + start, width: Math.min(end, px(episodeLength(shots))) - start }}
      onContextMenu={(e) => menu(hit(e), e)}
      onClick={(e) => {
        const shot = hit(e);
        pick(shot, e);
        if (!e.detail || e.detail === 2)
          view.zoomTo(shot.timeline_start_us, shot.timeline_start_us + shot.duration_us);
      }}
      onPointerMove={(e) => {
        const shot = hit(e);
        e.currentTarget.title =
          shot.title + " · " + formatTimecode(shot.timeline_start_us) + " · 双击放大";
      }}
    >
      <canvas ref={canvas} />
    </button>
  );
}

// The same shot can cover many viewports at frame-level zoom. Repeat
// only the visible cells, and never stretch a portrait into a panorama.
function StillStrip({
  url,
  width,
  height,
  from,
  to,
}: {
  url: string;
  width: number;
  height: number;
  from: number;
  to: number;
}) {
  const count = Math.max(1, Math.round(width / Math.max(48, (height * 16) / 9)));
  const cell = width / count;
  const first = Math.max(0, Math.floor(from / cell));
  const last = Math.min(count, Math.ceil(to / cell));
  const items = [];
  for (let i = first; i < last; i++)
    items.push(
      <span key={i} className="vtl-film-cell" style={{ left: i * cell, width: cell + 0.5 }}>
        <LibraryThumbnail url={url} fallback={<Video size={16} />} />
      </span>,
    );
  return <>{items}</>;
}

function Clip({
  tracks,
  shot,
  left,
  width,
  height,
  duration,
}: {
  tracks: Tracks;
  shot: AssembledShot;
  left: number;
  width: number;
  height: number;
  duration: number;
}) {
  const { selected, primary, view, span, film, gesture, pick, menu } = tracks;
  const { drag } = gesture;
  const focus = primary === shot.shot_id;
  const asset = shot.picture_asset;
  const bundled = !!sampleSheet(asset);
  const take = shot.picture_take;
  const thumb = toPlayableUrl(asset?.thumbnail_path);
  const trimming = drag?.kind === "trim" && drag.shot === shot;
  const moving = drag?.kind === "move" && drag.moving.has(shot.shot_id);
  const hidden = width < 12;
  const hasHandles = !!take && !!asset && width >= 32;

  function handle(edge: TrimEdge) {
    const start = edge === "trim_in_us";
    return (
      <button
        className="vtl-handle"
        data-edge={start ? "in" : "out"}
        data-active={(trimming && drag.edge === edge) || undefined}
        tabIndex={focus ? 0 : -1}
        title={start ? "拖动裁剪开头" : "拖动裁剪结尾"}
        aria-label={shot.title + (start ? "裁剪开头" : "裁剪结尾")}
        aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight"
        onPointerDown={(e) => gesture.begin(e, { kind: "trim", shot, edge })}
        onKeyDown={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || !["ArrowLeft", "ArrowRight"].includes(e.key))
            return;
          e.preventDefault();
          gesture.nudge(shot, edge, (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1));
        }}
      />
    );
  }

  return (
    <div
      data-shot-drop={shot.shot_id}
      className="vtl-clip"
      data-selected={selected.has(shot.shot_id) || undefined}
      data-missing={!take || undefined}
      data-trimming={trimming || undefined}
      data-moving={moving || undefined}
      style={{ left: LEAD + left, width }}
      onContextMenu={(e) => menu(shot, e)}
    >
      <button
        className="vtl-clip-body"
        tabIndex={focus ? 0 : -1}
        aria-current={focus || undefined}
        aria-pressed={selected.has(shot.shot_id)}
        aria-label={shot.title + "，" + formatTimecode(duration)}
        title={shot.title + " · " + (take?.label ?? "待选片") + " · " + formatTimecode(duration)}
        onPointerDown={(e) => gesture.begin(e, { kind: "move", shot })}
        onClick={(e) => pick(shot, e)}
        onDoubleClick={() => view.zoomTo(shot.timeline_start_us, shot.timeline_start_us + duration)}
      >
        {!hidden && (
          <>
            <span className="vtl-art">
              <span className="vtl-still">
                {thumb ? (
                  <StillStrip
                    url={thumb}
                    width={width}
                    height={height}
                    from={span.start - left}
                    to={span.end - left}
                  />
                ) : (
                  <>
                    {take ? <Video size={16} /> : <ImageOff size={16} />}
                    {width >= 132 && <span>{take?.label ?? "待选片"}</span>}
                  </>
                )}
              </span>
              {(film ?? bundled) && asset?.kind === "video" && (width >= 96 || bundled) && (
                <Filmstrip
                  shot={shot}
                  trim={trimming ? drag : undefined}
                  width={width}
                  height={height}
                  from={span.start - left}
                  to={span.end - left}
                />
              )}
            </span>
            {width >= 42 && (
              <span className="vtl-clip-info">
                <strong>{width < 76 ? String(shot.shot_number).padStart(2, "0") : shot.title}</strong>
                {width >= 116 && <span>{formatSec(duration)}</span>}
              </span>
            )}
          </>
        )}
      </button>
      {hasHandles && (
        <>
          {handle("trim_in_us")}
          {handle("trim_out_us")}
        </>
      )}
    </div>
  );
}

export function TimelineTracks(tracks: Tracks) {
  const { shots, span, gesture, view, selected, pick, menu } = tracks;
  const picture = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(44);
  useLayoutEffect(() => {
    const el = picture.current!;
    const measure = () => setHeight(Math.max(1, el.clientHeight - 6));
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  const { px } = view;
  const trim = gesture.drag?.kind === "trim" ? gesture.drag : null;
  const items = span.overview ? [] : shots.slice(span.first, span.last + 1);
  if (trim && !items.includes(trim.shot)) items.push(trim.shot);
  const clips = items.map((shot) => {
    let start = shot.timeline_start_us;
    let duration = shot.duration_us;
    if (trim && shot === trim.shot) {
      if (trim.edge === "trim_in_us") start += trim.change.offset;
      duration = trim.change.duration;
    } else if (trim && trim.edge === "trim_out_us" && start > trim.shot.timeline_start_us) {
      start += trim.change.offset;
    }
    return { shot, left: px(start), width: Math.max(0.5, px(duration) - 1), duration };
  });

  return (
    <>
      <div className="vtl-lane vtl-picture" ref={picture}>
        {span.overview ? (
          <Overview lane="picture" tracks={tracks} />
        ) : (
          clips.map((clip) => (
            <Clip key={clip.shot.shot_id} tracks={tracks} {...clip} height={height} />
          ))
        )}
      </div>
      <div className="vtl-lane vtl-voice">
        {!tracks.hasVoice ? null : span.overview ? (
          <Overview lane="voice" tracks={tracks} />
        ) : (
          clips.map(({ shot, left, duration }) => {
            const take = shot.voice_take;
            const length = voiceDuration(shot, duration);
            if (!take || !length) return null;
            const width = Math.max(1, px(length) - 1);
            return (
              <button
                key={shot.shot_id}
                tabIndex={-1}
                aria-label={shot.title + "的配音"}
                aria-pressed={selected.has(shot.shot_id)}
                className="vtl-linked"
                data-muted={take.muted || undefined}
                title={take.label + " · " + formatTimecode(length)}
                onClick={(e) => pick(shot, e)}
                onContextMenu={(e) => menu(shot, e)}
                style={{ left: LEAD + left, width }}
              >
                <Wave asset={shot.voice_asset} duration={length} start={take.trim_in_us} />
                {width > 52 && (
                  <span className="vtl-gain">
                    {take.muted ? <VolumeX size={14} /> : Math.round(take.volume * 100) + "%"}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
      {tracks.children}
      <div className="vtl-lane vtl-subtitle">
        {span.overview ? (
          <Overview lane="subtitle" tracks={tracks} />
        ) : (
          clips.map(
            ({ shot, left, width }) =>
              shot.subtitle_enabled &&
              shot.dialogue_text && (
                <button
                  key={shot.shot_id}
                  tabIndex={-1}
                  className="vtl-linked"
                  aria-pressed={selected.has(shot.shot_id)}
                  aria-label={shot.title + "的字幕"}
                  title={shot.dialogue_text}
                  onClick={(e) => pick(shot, e)}
                  onContextMenu={(e) => menu(shot, e)}
                  style={{ left: LEAD + left, width }}
                >
                  {width > 24 && <span>{shot.dialogue_text}</span>}
                </button>
              ),
          )
        )}
      </div>
    </>
  );
}
