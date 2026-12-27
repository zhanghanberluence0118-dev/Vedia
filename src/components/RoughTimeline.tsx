import { Filmstrip } from "./Filmstrip";
import { Film } from "lucide-react";
import { isTauriEnv } from "../lib/api";
import { TrimEditor } from "./TrimEditor";
import { Magnet, Scaling } from "lucide-react";
import { useTimelineView } from "./useTimelineView";
import { SplitButton } from "./SplitButton";
import { RangeControls } from "./RangeControls";
import { rulerTime, shotAt, timelineTicks } from "../lib/timeline";
import { markedBounds } from "../lib/transport";
import { MusicTiming } from "./MusicTiming";
import type { ReviewControls } from "./DirectorReview";
import { Flag, BookmarkPlus, Plus, Trash2, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import { pickAndProbeMedia, toPlayableUrl } from "../lib/api";
import { formatSec, frameUs } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, AssembledShot } from "../types/vedia";

type Edge = "trim_in_us" | "trim_out_us";
type Drag = { shot: AssembledShot; edge: Edge; origin: number; value: number };

function Wave({ asset, start, duration }: { asset?: Asset | null; start: number; duration: number }) {
  const url = toPlayableUrl(asset?.thumbnail_path);
  if (!asset || !url || duration <= 0) return null;
  return (
    <img
      alt=""
      src={url}
      draggable={false}
      className="absolute h-full top-0 opacity-40 pointer-events-none max-w-none"
      style={{
        left: (-100 * start) / duration + "%",
        width: (100 * asset.duration_us) / duration + "%",
      }}
    />
  );
}

// Only this marker subscribes to playback ticks. The tracks stay untouched until an edit.
function Playhead({
  zoom,
  scroll,
  dragging,
}: {
  zoom: number;
  scroll: RefObject<HTMLDivElement>;
  dragging: boolean;
}) {
  const x = useWorkbenchStore((s) => (s.playheadUs * zoom) / 1e6);
  const playing = useWorkbenchStore((s) => s.isPlaying);
  useEffect(() => {
    const view = scroll.current;
    if (!view || dragging) return;
    if (x < view.scrollLeft || x > view.scrollLeft + view.clientWidth - 12)
      view.scrollLeft = Math.max(0, x - (playing ? 40 : view.clientWidth / 2));
  }, [x, playing, dragging, scroll]);
  return (
    <div
      style={{ transform: `translateX(${x}px)` }}
      className="absolute left-0 inset-y-0 w-0.5 bg-rose-400 pointer-events-none z-30"
    >
      <div className="w-2 h-2 -ml-[3px] bg-rose-400 rotate-45" />
    </div>
  );
}

export function RoughTimeline({
  review,
  transcriptOpen,
  toggleTranscript,
}: {
  review: ReviewControls;
  transcriptOpen: boolean;
  toggleTranscript: () => void;
}) {
  const [strip, setStrip] = useState(false);
  const pending = review.items.filter((item) => !item.mark.resolved);
  const project = useWorkbenchStore((s) => s.project);
  const selected = useWorkbenchStore((s) => s.selectedShotId);
  const {
    selectShot,
    setPlayheadUs,
    setIsPlaying,
    updateTake,
    updateBgm,
    deleteBgm,
    addBgmAssets,
    showToast,
  } = useWorkbenchStore.getState();
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const shots = useMemo(() => assembleEpisode(project), [project]);
  const total = shots.reduce((t, s) => t + s.duration_us, 0);
  const marks = useWorkbenchStore((s) => s.marks);
  const bounds = markedBounds(marks, total);
  const { scroll, zoom, manual, setManual, snapping, setSnap, width, origin, floor } =
    useTimelineView(total);
  const [drag, setDrag] = useState<Drag | null>(null);
  const visible = useMemo(() => {
    const first = shotAt(shots, (Math.max(0, origin - width) * 1e6) / zoom);
    const last = shotAt(shots, ((origin + width * 2) * 1e6) / zoom);
    const items = shots.slice(first, last + 1);
    if (drag && !items.includes(drag.shot) && shots.includes(drag.shot)) items.push(drag.shot);
    return items;
  }, [shots, width, origin, zoom, drag]);
  const px = (us: number) => (us * zoom) / 1e6;
  const frame = frameUs(project.settings.fps);
  const [musicId, setMusicId] = useState("");
  const tracks = ep?.bgm_clips ?? [];
  const music = tracks.find((b) => b.id === musicId) ?? tracks[0];
  const musicAsset = project.assets.find((a) => a.id === music?.asset_id);
  const ticks = useMemo(
    () => timelineTicks(total, zoom, Math.max(0, origin - width), width * 3),
    [zoom, total, width, origin],
  );

  function seek(e: PointerEvent<HTMLDivElement>) {
    const offset = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const raw = Math.max(0, Math.min(total, (offset * 1e6) / zoom));
    const us = rulerTime(shots, raw, total, frame, zoom, snapping && !e.altKey);
    const shot = shots[shotAt(shots, us)];
    if (shot && shot.shot_id !== selected) selectShot(shot.shot_id, false);
    setPlayheadUs(us);
  }

  function handle(shot: AssembledShot, edge: Edge) {
    const take = shot.picture_take;
    const asset = shot.picture_asset;
    if (!take || !asset) return null;
    const left = edge === "trim_in_us";
    const active = drag?.edge === edge && drag.shot === shot;
    return (
      <button
        key={edge}
        title={left ? "拖动裁剪开头" : "拖动裁剪结尾"}
        className={`absolute inset-y-0 w-2 z-10 cursor-ew-resize touch-none bg-indigo-300 hover:bg-white text-indigo-950 ${left ? "left-0" : "right-0"} ${selected === shot.shot_id ? "" : "opacity-0 group-hover:opacity-100"}`}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => {
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          setIsPlaying(false);
          selectShot(shot.shot_id, false);
          setDrag({ shot, edge, origin: e.clientX, value: take[edge] });
        }}
        onPointerMove={(e) => {
          if (!active) return;
          const delta = Math.round(((e.clientX - drag.origin) * 1e6) / zoom / frame);
          const next = take[edge] + Math.round(delta * frame);
          const value = left
            ? Math.max(0, Math.min(take.trim_out_us - 100000, next))
            : Math.min(asset.duration_us, Math.max(take.trim_in_us + 100000, next));
          setDrag({ ...drag, value });
        }}
        onPointerCancel={() => setDrag(null)}
        onPointerUp={() => {
          if (!active) return;
          if (drag.value !== take[edge]) {
            updateTake(shot.shot_id, "picture", take.id, { [edge]: drag.value });
            setPlayheadUs(
              shot.timeline_start_us +
                (left ? 0 : Math.max(0, drag.value - take.trim_in_us - Math.round(frame))),
            );
          }
          setDrag(null);
        }}
      >
        │
      </button>
    );
  }

  async function addMusic() {
    try {
      const assets = await pickAndProbeMedia("audio");
      if (assets.length) {
        addBgmAssets(assets);
        setMusicId(
          useWorkbenchStore
            .getState()
            .project.episodes.find((e) => e.id === ep?.id)
            ?.bgm_clips.slice(-1)[0]?.id ?? "",
        );
      }
    } catch (err) {
      showToast("error", String(err));
    }
  }

  return (
    <section className="shrink-0 bg-surface-900 border-t border-surface-700 select-none text-xs text-slate-400">
      <div className="h-10 flex items-center gap-2 px-3 whitespace-nowrap border-b border-surface-800">
        <strong className="text-slate-200">粗剪时间线</strong>
        <span>
          {shots.length} 镜 · {formatSec(total)}
        </span>
        <SplitButton shots={shots} />
        <TrimEditor />
        <RangeControls total={total} />
        <span className="flex-1 truncate">
          {drag
            ? "源片位置 " + (drag.value / 1e6).toFixed(3) + " s"
            : "J K L 回放　G 定位　, . 逐帧　Q W 剪头尾　1–9 切版本"}
        </span>
        <div className="flex items-center gap-1">
          <button
            aria-pressed={review.open}
            className="flex items-center gap-1 px-2 py-1 rounded text-indigo-300 hover:bg-surface-800 aria-pressed:bg-indigo-500/20"
            onClick={() => review.setOpen(!review.open)}
          >
            <Flag size={13} />
            审片 {pending.length}
          </button>
          <button
            onClick={review.add}
            className="flex items-center gap-1 px-2 py-1 rounded hover:bg-surface-800 text-slate-200"
            title="在播放头添加批注 (N)"
          >
            <BookmarkPlus size={14} />
            批注 N
          </button>
        </div>
        <button
          title="吸附切点 (S) · 按住 Alt 暂停吸附"
          aria-pressed={snapping}
          onClick={() => setSnap(!snapping)}
          className="p-1.5 rounded aria-pressed:bg-indigo-400/15 aria-pressed:text-indigo-300"
        >
          <Magnet size={14} />
        </button>
        <button
          title="适配整集 (反斜杠)"
          aria-pressed={manual === null}
          onClick={() => setManual(null)}
          className="p-1.5 rounded aria-pressed:bg-indigo-400/15 aria-pressed:text-indigo-300"
        >
          <Scaling size={14} />
        </button>
        <label className="flex items-center gap-2">
          缩放
          <input
            type="range"
            min={Math.log(floor)}
            max={Math.log(600)}
            step="any"
            title="以播放头为中心缩放 (- / +)"
            aria-valuetext={zoom.toFixed(1) + " 像素/秒"}
            value={Math.log(zoom)}
            onChange={(e) => setManual(Math.exp(e.target.valueAsNumber))}
            className="w-24 accent-indigo-400"
          />
        </label>
        <button onClick={addMusic} className="flex items-center gap-1 text-amber-300">
          <Plus size={14} />
          添加配乐
        </button>
      </div>
      <div className="flex">
        <div className="w-24 shrink-0 bg-surface-950/60 border-r border-surface-700 pl-4">
          <div className="h-6" />
          <div className="h-14 flex items-center gap-1 text-slate-200">
            主画面
            {isTauriEnv() && (
              <button
                title="胶片模式 · 可见短视频多帧预览"
                aria-label="胶片模式"
                aria-pressed={strip}
                className="rounded p-1 hover:bg-surface-700 aria-pressed:text-indigo-300 aria-pressed:bg-indigo-500/20"
                onClick={() => setStrip(!strip)}
              >
                <Film size={14} />
              </button>
            )}
          </div>
          <div className="h-9 flex items-center text-emerald-300">配音</div>
          <div className="h-9 flex items-center text-amber-300">配乐</div>
          <div className="h-8 flex items-center text-sky-300 gap-1">
            字幕
            <button
              className="px-1.5 py-1 rounded bg-surface-800 hover:text-white aria-pressed:bg-indigo-500/30"
              title="字幕校对"
              aria-label="字幕校对"
              aria-pressed={transcriptOpen}
              onClick={toggleTranscript}
            >
              校对
            </button>
          </div>
        </div>
        <div ref={scroll} className="flex-1 overflow-x-auto overflow-y-hidden pb-1.5">
          <div className="relative min-w-full" style={{ width: px(total) + 60 }}>
            <div
              className="h-6 relative bg-surface-950/60 cursor-crosshair touch-none"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setIsPlaying(false);
                seek(e);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e);
              }}
            >
              {bounds && (
                <div
                  aria-label="标记区间"
                  className="absolute inset-y-0 bg-sky-400/20 border-x-2 border-sky-300 pointer-events-none"
                  style={{
                    left: px(bounds.startUs),
                    width: Math.max(2, px(bounds.endUs - bounds.startUs)),
                  }}
                />
              )}
              {pending.map((item) => (
                <button
                  key={item.mark.id}
                  title={item.mark.category + " · " + item.mark.text}
                  aria-label={"定位批注 " + item.mark.text}
                  className={`absolute z-10 bottom-0 hover:scale-125 ${item.reason ? "text-amber-300" : item.mark.redo ? "text-rose-300" : "text-indigo-300"}`}
                  style={{ left: px(item.time) }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => review.jump(item, true)}
                >
                  <Flag size={13} fill="currentColor" />
                </button>
              ))}
              {ticks.map(({ t: sec, label }) => (
                <span
                  key={sec}
                  style={{ left: sec * zoom }}
                  className="absolute border-l pl-1 font-mono text-[10px]"
                >
                  {label}
                </span>
              ))}
            </div>
            <div className="h-14 relative">
              {visible.map((s) => {
                const diff = drag?.shot === s ? px(drag.value - drag.shot.picture_take![drag.edge]) : 0;
                const shift = drag?.edge === "trim_in_us" ? diff : 0;
                const thumb = toPlayableUrl(s.picture_asset?.thumbnail_path);
                return (
                  <div
                    key={s.shot_id}
                    data-shot-drop={s.shot_id}
                    className={`group absolute top-1 bottom-1 cursor-pointer rounded border overflow-hidden ${drag?.shot === s ? "z-20" : ""} ${selected === s.shot_id ? "border-indigo-400 bg-indigo-950" : "bg-surface-800 border-surface-700"}`}
                    style={{
                      left: px(s.timeline_start_us) + shift,
                      width: Math.max(2, px(s.duration_us) + diff - 2 * shift - 1),
                    }}
                    onClick={() => selectShot(s.shot_id)}
                    title={s.title}
                  >
                    {thumb && (
                      <img
                        loading="lazy"
                        src={thumb}
                        alt=""
                        draggable={false}
                        className="absolute inset-0 w-full h-full object-cover opacity-40"
                      />
                    )}
                    {strip && s.picture_asset?.kind === "video" && px(s.duration_us) >= 144 && (
                      <Filmstrip shot={s} />
                    )}
                    <div className="relative truncate px-3 pt-1 text-white">{s.title}</div>
                    <div className="relative truncate px-3 text-[10px]">
                      {s.picture_take?.label ?? "待选片"} · {formatSec(s.duration_us)}
                    </div>
                    {handle(s, "trim_in_us")}
                    {handle(s, "trim_out_us")}
                  </div>
                );
              })}
            </div>
            <div className="h-9 relative bg-surface-950/40">
              {visible.map((s) => {
                const t = s.voice_take;
                if (!t) return null;
                const dur = Math.min(s.duration_us, t.trim_out_us - t.trim_in_us);
                return (
                  <button
                    key={s.shot_id}
                    onClick={() => selectShot(s.shot_id)}
                    style={{ left: px(s.timeline_start_us), width: Math.max(1, px(dur) - 1) }}
                    className="absolute top-1 bottom-1 rounded overflow-hidden bg-emerald-600/25 text-emerald-100"
                  >
                    <Wave asset={s.voice_asset} start={t.trim_in_us} duration={dur} />
                    <span className="relative bg-emerald-950/75 px-1">
                      {Math.round(t.volume * 100)}%
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="h-9 relative">
              {music && (
                <div
                  className="absolute top-1 bottom-1 overflow-hidden bg-amber-500/20 rounded"
                  style={{
                    left: px(music.timeline_start_us),
                    width: px(
                      Math.max(
                        0,
                        Math.min(music.trim_out_us - music.trim_in_us, total - music.timeline_start_us),
                      ),
                    ),
                    opacity: music.muted ? 0.3 : 1,
                  }}
                >
                  <Wave
                    asset={project.assets.find((a) => a.id === music.asset_id)}
                    start={music.trim_in_us}
                    duration={Math.min(
                      music.trim_out_us - music.trim_in_us,
                      total - music.timeline_start_us,
                    )}
                  />
                </div>
              )}
              {music && (
                <div className="sticky left-1 w-fit flex items-center gap-2 h-9 text-amber-200">
                  <select
                    aria-label="选择要调节的配乐"
                    className="max-w-48 bg-surface-900 rounded"
                    value={music.id}
                    onChange={(e) => setMusicId(e.target.value)}
                  >
                    {tracks.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </select>
                  <button
                    title="静音/取消静音"
                    onClick={() => updateBgm(music.id, { muted: !music.muted })}
                  >
                    {music.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                  </button>
                  <input
                    aria-label="配乐音量"
                    className="w-20 accent-amber-400"
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={music.volume}
                    onChange={(e) => updateBgm(music.id, { volume: Number(e.target.value) })}
                  />
                  {Math.round(music.volume * 100)}%
                  {musicAsset && (
                    <MusicTiming
                      key={music.id}
                      clip={music}
                      asset={musicAsset}
                      total={total}
                      shots={shots}
                    />
                  )}
                  <button title="删除配乐" onClick={() => deleteBgm(music.id)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              )}
            </div>
            <div className="h-8 relative bg-surface-950/40">
              {visible.map(
                (s) =>
                  s.subtitle_enabled &&
                  s.dialogue_text && (
                    <button
                      key={s.shot_id}
                      onClick={() => selectShot(s.shot_id)}
                      style={{
                        left: px(s.timeline_start_us),
                        width: Math.max(1, px(s.duration_us) - 1),
                      }}
                      title={s.dialogue_text}
                      className="absolute top-1 bottom-1 truncate text-left px-1 bg-sky-500/20 text-sky-200 rounded"
                    >
                      {s.dialogue_text}
                    </button>
                  ),
              )}
            </div>
            <Playhead scroll={scroll} zoom={zoom} dragging={!!drag} />
          </div>
        </div>
      </div>
    </section>
  );
}
