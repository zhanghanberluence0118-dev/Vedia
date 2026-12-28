import { MusicTiming } from "./MusicTiming";
import type { ReviewControls } from "./DirectorReview";
import { Flag, BookmarkPlus, Plus, Trash2, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from "react";
import { pickAndProbeMedia, toPlayableUrl } from "../lib/api";
import { episodeMix, LOUDNESS_PRESETS } from "../lib/audioMix";
import { formatSec, frameUs } from "../lib/time";
import { drawWaveform, loadWaveformPeaks } from "../lib/waveform";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import { timelineDuration, transitionLabel } from "../lib/transitions";
import type { Asset, AssembledShot } from "../types/vedia";

type Edge = "trim_in_us" | "trim_out_us";
type Drag = { shot: AssembledShot; edge: Edge; origin: number; value: number };

function Wave({
  asset,
  start,
  duration,
  color,
}: {
  asset?: Asset | null;
  start: number;
  duration: number;
  color: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Uint8Array | null>(null);
  useEffect(() => {
    let cancelled = false;
    setPeaks(null);
    void loadWaveformPeaks(asset).then((next) => {
      if (!cancelled) setPeaks(next);
    });
    return () => {
      cancelled = true;
    };
  }, [asset?.id, asset?.peaks_path, asset?.source_path]);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !peaks || !asset || duration <= 0) return;
    const paint = () => drawWaveform(el, peaks, asset.duration_us, start, duration, color);
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    return () => observer.disconnect();
  }, [peaks, asset, start, duration, color]);
  if (!asset || duration <= 0) return null;
  return (
    <canvas
      ref={canvas}
      aria-hidden
      className="absolute inset-0 h-full w-full pointer-events-none opacity-80"
    />
  );
}

function TrackButtons({
  track,
  label,
}: {
  track: "picture" | "voice" | "bgm";
  label: string;
}) {
  const project = useWorkbenchStore((s) => s.project);
  const toggle = useWorkbenchStore((s) => s.toggleTrackMix);
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const mix = episodeMix(ep);
  const state = mix[track];
  return (
    <div className="flex items-center gap-1">
      <span className="w-12 truncate">{label}</span>
      <button
        type="button"
        title={`${label}静音`}
        aria-label={`${label}静音`}
        aria-pressed={state.muted}
        className={`w-5 h-5 rounded text-[10px] font-semibold ${state.muted ? "bg-rose-500/30 text-rose-200" : "bg-surface-800 text-slate-400"}`}
        onClick={() => toggle(track, "muted")}
      >
        M
      </button>
      <button
        type="button"
        title={`${label}独奏`}
        aria-label={`${label}独奏`}
        aria-pressed={state.solo}
        className={`w-5 h-5 rounded text-[10px] font-semibold ${state.solo ? "bg-amber-400/30 text-amber-100" : "bg-surface-800 text-slate-400"}`}
        onClick={() => toggle(track, "solo")}
      >
        S
      </button>
    </div>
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
  const zoomRef = useRef(zoom);
  useEffect(() => {
    const view = scroll.current;
    if (!view) {
      zoomRef.current = zoom;
      return;
    }
    if (zoomRef.current !== zoom) {
      const playhead = useWorkbenchStore.getState().playheadUs;
      const x = (playhead * zoom) / 1e6;
      view.scrollLeft = Math.max(0, x - view.clientWidth / 2);
      zoomRef.current = zoom;
    }
  }, [zoom, scroll]);
  useEffect(() => {
    const view = scroll.current;
    if (!view || dragging) return;
    const margin = playing ? view.clientWidth * 0.35 : view.clientWidth / 2;
    if (x < view.scrollLeft + 16 || x > view.scrollLeft + view.clientWidth - 16)
      view.scrollLeft = Math.max(0, x - margin);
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

export function RoughTimeline({ review }: { review: ReviewControls }) {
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
    updateAudioMix,
    showToast,
  } = useWorkbenchStore.getState();
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const shots = useMemo(() => assembleEpisode(project), [project]);
  const total = timelineDuration(shots);
  const zoom = useWorkbenchStore((s) => s.timelineZoom);
  const setZoom = useWorkbenchStore((s) => s.setTimelineZoom);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [snapAt, setSnapAt] = useState<number | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const playheadUs = useWorkbenchStore((s) => s.playheadUs);
  const px = (us: number) => (us * zoom) / 1e6;
  const frame = frameUs(project.settings.fps);
  const [musicId, setMusicId] = useState("");
  const tracks = ep?.bgm_clips ?? [];
  const music = tracks.find((b) => b.id === musicId) ?? tracks[0];
  const musicAsset = project.assets.find((a) => a.id === music?.asset_id);
  const mix = episodeMix(ep);
  const step = Math.max(1, Math.ceil(total / 1e9));
  const ticks = useMemo(
    () => Array.from({ length: Math.ceil(total / 1e6 / step) + 1 }, (_, i) => i * step),
    [total, step],
  );

  function seek(e: PointerEvent<HTMLDivElement>) {
    const offset = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const raw = Math.max(0, Math.min(total, (offset * 1e6) / zoom));
    const cut = shots.find((s) => Math.abs(px(s.timeline_start_us - raw)) <= 5);
    const us =
      !e.altKey && cut
        ? cut.timeline_start_us
        : Math.min(total, Math.round(Math.round(raw / frame) * frame));
    const shot =
      shots.find((s) => us < s.timeline_start_us + s.duration_us) ?? shots[shots.length - 1];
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
          let value = left
            ? Math.max(0, Math.min(take.trim_out_us - 100000, next))
            : Math.min(asset.duration_us, Math.max(take.trim_in_us + 100000, next));
          let snapped: number | null = null;
          if (!e.altKey) {
            const timelineEdge =
              shot.timeline_start_us + (left ? 0 : shot.duration_us) + (value - take[edge]);
            const points = [
              playheadUs,
              ...shots.flatMap((s) => [s.timeline_start_us, s.timeline_start_us + s.duration_us]),
            ];
            const hit = points.find((p) => Math.abs(px(p - timelineEdge)) <= 6);
            if (hit !== undefined) {
              const deltaUs = hit - timelineEdge;
              const candidate = value + deltaUs;
              value = left
                ? Math.max(0, Math.min(take.trim_out_us - 100000, candidate))
                : Math.min(asset.duration_us, Math.max(take.trim_in_us + 100000, candidate));
              snapped = hit;
            }
          }
          setSnapAt(snapped);
          setDrag({ ...drag, value });
        }}
        onPointerCancel={() => {
          setDrag(null);
          setSnapAt(null);
        }}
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
          setSnapAt(null);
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
      <div className="min-h-10 flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1 border-b border-surface-800">
        <strong className="text-slate-200">粗剪时间线</strong>
        <span>
          {shots.length} 镜 · {formatSec(total)}
        </span>
        <span className="flex-1 truncate">
          {drag
            ? "源片位置 " +
              (drag.value / 1e6).toFixed(3) +
              " s" +
              (snapAt !== null ? " · 已吸附" : "")
            : "空格 播放　J K L 穿梭　← → 切镜　, . 逐帧　Q W 剪头尾　[ ] 切版本　C 对照"}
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
        <label className="flex items-center gap-1 text-emerald-200">
          <input
            type="checkbox"
            checked={mix.voice_loudness_enabled}
            onChange={(e) => updateAudioMix({ voice_loudness_enabled: e.target.checked })}
          />
          响度均衡
        </label>
        <select
          aria-label="目标响度"
          className="bg-surface-900 rounded"
          value={mix.voice_loudness_target_lufs}
          disabled={!mix.voice_loudness_enabled}
          onChange={(e) => updateAudioMix({ voice_loudness_target_lufs: Number(e.target.value) })}
        >
          {LOUDNESS_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.value}>
              {preset.label}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1 text-amber-200">
          <input
            type="checkbox"
            checked={mix.bgm_ducking_enabled}
            onChange={(e) => updateAudioMix({ bgm_ducking_enabled: e.target.checked })}
          />
          配乐闪避
        </label>
        <label className="flex items-center gap-1">
          压低
          <input
            aria-label="闪避幅度"
            type="range"
            min="-24"
            max="-3"
            step="1"
            disabled={!mix.bgm_ducking_enabled}
            value={mix.bgm_ducking_db}
            onChange={(e) => updateAudioMix({ bgm_ducking_db: Number(e.target.value) })}
            className="w-16 accent-amber-400"
          />
          {mix.bgm_ducking_db} dB
        </label>
        <label className="flex items-center gap-2">
          缩放
          <input
            type="range"
            min="36"
            max="200"
            value={zoom}
            onChange={(e) => setZoom(Number(e.target.value))}
            className="w-24 accent-indigo-400"
          />
        </label>
        <button onClick={addMusic} className="flex items-center gap-1 text-amber-300">
          <Plus size={14} />
          添加配乐
        </button>
      </div>
      <div className="flex">
        <div className="w-28 shrink-0 bg-surface-950/60 border-r border-surface-700 pl-2 pr-1">
          <div className="h-6" />
          <div className="h-14 flex items-center text-slate-200">
            <TrackButtons track="picture" label="主画面" />
          </div>
          <div className="h-12 flex items-center text-emerald-300">
            <TrackButtons track="voice" label="配音" />
          </div>
          <div className="h-12 flex items-center text-amber-300">
            <TrackButtons track="bgm" label="配乐" />
          </div>
          <div className="h-8 flex items-center text-sky-300 pl-1">字幕</div>
        </div>
        <div
          ref={scroll}
          className="flex-1 overflow-x-auto overflow-y-hidden pb-1.5"
          onWheel={(e) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            setZoom(zoom * (e.deltaY > 0 ? 0.9 : 1.1));
          }}
        >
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
              {ticks.map((sec) => (
                <span
                  key={sec}
                  style={{ left: sec * zoom }}
                  className="absolute border-l pl-1 font-mono text-[10px]"
                >
                  {sec}s
                </span>
              ))}
            </div>
            <div className="h-14 relative">
              {shots.map((s) => {
                const diff =
                  drag?.shot === s ? px(drag.value - drag.shot.picture_take![drag.edge]) : 0;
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
                    <div className="relative truncate px-3 pt-1 text-white">{s.title}</div>
                    <div className="relative truncate px-3 text-[10px]">
                      {s.picture_take?.label ?? "待选片"} · {formatSec(s.duration_us)}
                    </div>
                    {handle(s, "trim_in_us")}
                    {handle(s, "trim_out_us")}
                    {s.transition_out.kind !== "none" && (
                      <span
                        data-testid="transition-marker"
                        className="absolute right-1 bottom-1 px-1 rounded bg-black/70 text-[9px] text-amber-200"
                      >
                        {transitionLabel(s.transition_out.kind)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="h-12 relative bg-surface-950/40">
              {shots.map((s) => {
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
                    <Wave
                      asset={s.voice_asset}
                      start={t.trim_in_us}
                      duration={dur}
                      color="rgba(167,243,208,0.85)"
                    />
                    <span className="relative bg-emerald-950/75 px-1">
                      {Math.round(t.volume * 100)}%
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="h-12 relative">
              {music && (
                <div
                  className="absolute top-1 bottom-1 overflow-hidden bg-amber-500/20 rounded"
                  style={{
                    left: px(music.timeline_start_us),
                    width: px(
                      Math.max(
                        0,
                        Math.min(
                          music.trim_out_us - music.trim_in_us,
                          total - music.timeline_start_us,
                        ),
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
                    color="rgba(253,230,138,0.9)"
                  />
                </div>
              )}
              {music && (
                <div className="sticky left-1 w-fit flex items-center gap-2 h-12 text-amber-200">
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
              {shots.map(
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
            {snapAt !== null && (
              <div
                className="absolute inset-y-0 w-px bg-amber-300 z-20 pointer-events-none"
                style={{ left: px(snapAt) }}
              />
            )}
            <Playhead scroll={scroll} zoom={zoom} dragging={!!drag} />
          </div>
        </div>
      </div>
    </section>
  );
}
