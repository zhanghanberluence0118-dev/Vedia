import { runWorkbenchCommand } from "../lib/commands";
import { Frame, Minimize, Maximize } from "lucide-react";
import { useState as useMonitorState } from "react";
import { Timecode } from "./Timecode";
import { shotAt } from "../lib/timeline";
import { advancePlayhead } from "../lib/transport";
import { AudioClip, syncMedia } from "./AudioClip";
import { Mixer } from "./Mixer";
import { monitorGain, type Bus } from "../lib/audio";
import { Pause, Play, Repeat, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useLayoutEffect } from "react";
import { toPlayableUrl } from "../lib/api";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";

export function PreviewStage() {
  const [guides, setGuides] = useMonitorState(false);
  const [cinema, setCinema] = useMonitorState(false);
  const [failed, setFailed] = useMonitorState<string | null>(null);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing ||
        e.repeat ||
        document.querySelector("dialog[open],[role=dialog]") ||
        (e.target instanceof Element &&
          e.target.closest("input,select,textarea,[contenteditable=true]"))
      )
        return;
      if (e.code === "KeyF") {
        e.preventDefault();
        setCinema((s) => !s);
      }
      if (e.key === "Escape") setCinema(false);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const project = useWorkbenchStore((s) => s.project);
  const episode = project.episodes.find((e) => e.id === project.active_episode_id);
  const playheadUs = useWorkbenchStore((s) => s.playheadUs);
  const isPlaying = useWorkbenchStore((s) => s.isPlaying);
  const contextLoopEnabled = useWorkbenchStore((s) => s.contextLoopEnabled);

  const setPlayheadUs = useWorkbenchStore((s) => s.setPlayheadUs);
  const setIsPlaying = useWorkbenchStore((s) => s.setIsPlaying);
  const toggleContextLoop = useWorkbenchStore((s) => s.toggleContextLoop);
  const selectShot = useWorkbenchStore((s) => s.selectShot);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const assembled = useMemo(() => assembleEpisode(project), [project]);
  const totalDurationUs = useMemo(
    () => assembled.reduce((acc, s) => acc + s.duration_us, 0),
    [assembled],
  );

  const [solo, setSolo] = useState<Bus | null>(null);
  useEffect(() => setSolo(null), [project.id, episode?.id]);
  const gain = useMemo(
    () => monitorGain(assembled, episode?.bgm_clips ?? [], totalDurationUs),
    [assembled, episode, totalDurationUs],
  );
  const channel = (bus: Bus) => (!solo || solo === bus ? gain : 0);

  const currentShot = assembled[shotAt(assembled, playheadUs)] ?? null;
  useEffect(() => {
    if (playheadUs > totalDurationUs || (!totalDurationUs && isPlaying)) {
      setIsPlaying(false);
      setPlayheadUs(totalDurationUs);
    }
  }, [playheadUs, totalDurationUs, isPlaying, setIsPlaying, setPlayheadUs]);

  // Master playback RAF loop
  useEffect(() => {
    if (!isPlaying || totalDurationUs <= 0) return;
    let lastTs = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const dtUs = Math.round((now - lastTs) * 1000);
      lastTs = now;
      const state = useWorkbenchStore.getState();
      if (!state.isPlaying) return;
      const { time, stop } = advancePlayhead(
        state.playheadUs,
        dtUs,
        state.playbackRate,
        totalDurationUs,
        state.loopRange,
      );
      setPlayheadUs(time);
      if (stop) {
        setIsPlaying(false);
        return;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, totalDurationUs, contextLoopEnabled, setPlayheadUs, setIsPlaying]);

  const picUrl = toPlayableUrl(currentShot?.picture_asset?.source_path);

  useEffect(() => setFailed(null), [picUrl]);
  const isImage = currentShot?.picture_asset?.kind === "image";

  const playbackRate = useWorkbenchStore((s) => s.playbackRate);
  const syncVideo = () => {
    if (!videoRef.current || !currentShot?.picture_take || isImage) return;
    const offset = playheadUs - currentShot.timeline_start_us + currentShot.picture_take.trim_in_us;
    const take = currentShot.picture_take;
    const volume = take.muted ? 0 : take.volume * channel("picture");
    syncMedia(videoRef.current, offset / 1e6, isPlaying, volume, playbackRate);
  };
  useLayoutEffect(syncVideo, [playheadUs, isPlaying, currentShot, isImage, playbackRate, gain, solo]);

  const stepShot = (dir: -1 | 1) => {
    if (!currentShot) return;
    const idx = assembled.findIndex((s) => s.shot_id === currentShot.shot_id);
    const next = assembled[idx + dir];
    if (next) {
      selectShot(next.shot_id, true);
    }
  };

  const aspectClass =
    project.settings.aspect === "9:16"
      ? "aspect-[9/16] h-full"
      : project.settings.aspect === "1:1"
        ? "aspect-square h-[min(100cqw,100cqh)]"
        : "aspect-video w-[min(100cqw,177.777cqh)]";

  return (
    <section
      aria-label="节目监视器"
      className={`flex-1 bg-surface-950 flex flex-col items-center justify-between p-3 min-h-0 select-none ${cinema ? "fixed inset-0 z-40" : "relative"}`}
    >
      <Mixer
        shot={currentShot}
        music={episode?.bgm_clips ?? []}
        totalUs={totalDurationUs}
        gain={gain}
        solo={solo}
        setSolo={setSolo}
      />
      {/* Monitor canvas */}
      <div className="flex-1 w-full flex items-center justify-center min-h-0 [container-type:size]">
        <div
          data-shot-drop={currentShot?.shot_id}
          className={`relative bg-black rounded-lg overflow-hidden border border-surface-700/80 shadow-2xl flex items-center justify-center ${aspectClass}`}
        >
          {picUrl ? (
            isImage ? (
              <img
                onError={() => setFailed(picUrl)}
                src={picUrl}
                alt=""
                className="w-full h-full object-contain"
              />
            ) : (
              <video
                onError={() => setFailed(picUrl)}
                ref={videoRef}
                onLoadedMetadata={syncVideo}
                src={picUrl}
                playsInline
                className="w-full h-full object-contain"
              />
            )
          ) : (
            <div className="text-center px-3">
              <div className="text-sm font-medium text-slate-300">
                {currentShot ? `${currentShot.title} · 尚无画面` : "暂无镜头"}
              </div>
              <div className="text-xs text-slate-500 mt-1">拖入视频或图片，开始选片</div>
              {project.assets.length === 0 && !isPlaying && (
                <button
                  className="vd-button mt-3"
                  onClick={() => runWorkbenchCommand("project-example")}
                >
                  打开示例《末班车》
                </button>
              )}
            </div>
          )}

          {currentShot?.voice_asset && currentShot.voice_take && (
            <AudioClip
              key={currentShot.voice_take.id}
              clip={currentShot.voice_take}
              path={currentShot.voice_asset.source_path}
              startUs={currentShot.timeline_start_us}
              endUs={currentShot.timeline_start_us + currentShot.duration_us}
              gain={channel("voice")}
            />
          )}
          {episode?.bgm_clips.map((clip) => {
            const asset = project.assets.find((a) => a.id === clip.asset_id);
            return (
              asset &&
              !clip.muted && (
                <AudioClip
                  key={clip.id}
                  clip={clip}
                  path={asset.source_path}
                  startUs={clip.timeline_start_us}
                  endUs={totalDurationUs}
                  gain={channel("music")}
                />
              )
            );
          })}

          {failed && failed === picUrl && (
            <p className="absolute inset-0 grid place-items-center bg-black/85 text-xs text-amber-300">
              画面无法解码，请检查素材路径或编码格式
            </p>
          )}
          {guides && (
            <div className="absolute inset-0 pointer-events-none" aria-label="安全框">
              <div className="absolute inset-[5%] border border-white/50" />
              <div className="absolute inset-[10%] border border-dashed border-white/50" />
            </div>
          )}
          {/* Current shot badge */}
          {currentShot && (
            <div className="absolute top-2.5 left-2.5 max-w-[90%] truncate px-2 py-0.5 rounded bg-black/65 backdrop-blur text-[11px] text-slate-200 border border-white/10">
              S{currentShot.scene_number} · {currentShot.title}
              {currentShot.picture_take && (
                <span className="ml-1.5 text-indigo-300 font-semibold">
                  {currentShot.picture_take.label}
                </span>
              )}
            </div>
          )}

          {/* Subtitle overlay preview */}
          {currentShot && currentShot.subtitle_enabled && currentShot.dialogue_text.trim() && (
            <div className="absolute bottom-5 inset-x-4 text-center pointer-events-none">
              <span className="inline-block px-3 py-1 rounded bg-black/70 text-white text-sm font-medium leading-relaxed shadow whitespace-pre-wrap break-words">
                {currentShot.dialogue_text}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Transport controls */}
      <div className="w-full max-w-2xl mt-2.5 flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg bg-surface-900 border border-surface-700/80">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => stepShot(-1)}
            className="p-1.5 rounded hover:bg-surface-800 text-slate-300 transition"
            title="上一镜头 (←)"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              if (!isPlaying && playheadUs >= totalDurationUs) {
                setPlayheadUs(0);
              }
              setIsPlaying(!isPlaying);
            }}
            className="w-8 h-8 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center transition"
            title="播放 / 暂停 (Space)"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>
          <button
            onClick={() => stepShot(1)}
            className="p-1.5 rounded hover:bg-surface-800 text-slate-300 transition"
            title="下一镜头 (→)"
          >
            <SkipForward className="w-4 h-4" />
          </button>

          <Timecode shots={assembled} />
        </div>

        <div className="flex gap-2 items-center">
          <button
            title="安全框"
            aria-pressed={guides}
            onClick={() => setGuides(!guides)}
            className="text-slate-400 aria-pressed:text-indigo-300 p-1"
          >
            <Frame size={15} />
          </button>
          {/* Context loop toggle (Killer AI drama review feature) */}
          <button
            onClick={toggleContextLoop}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium border transition ${
              contextLoopEnabled
                ? "bg-indigo-500/20 text-indigo-300 border-indigo-500/40"
                : "bg-surface-800 text-slate-400 border-surface-700 hover:text-slate-200"
            }`}
            title="切版本时自动从上一镜末尾 1 秒播到下一镜开头 1 秒，瞬间检查接戏流畅度"
          >
            <Repeat className="w-3.5 h-3.5" />
            <span className="whitespace-nowrap">接戏连播 ±1s</span>
          </button>
          <button
            title="大屏监视器 (F)"
            aria-pressed={cinema}
            onClick={() => setCinema(!cinema)}
            className="text-slate-300 p-1"
          >
            {cinema ? <Minimize size={15} /> : <Maximize size={15} />}
          </button>
        </div>
      </div>
    </section>
  );
}
