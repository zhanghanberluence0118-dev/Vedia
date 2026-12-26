import { AudioClip, syncMedia } from "./AudioClip";
import { PackagingBar } from "./PackagingBar";
import { SafeFrameOverlay } from "./SafeFrameOverlay";
import { Pause, Play, Repeat, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { toPlayableUrl } from "../lib/api";
import { normalizeSubtitleStyle, subtitlePreviewStyle } from "../lib/subtitles";
import { coveringShots, timelineDuration } from "../lib/transitions";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";

export function PreviewStage() {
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
  const incomingVideoRef = useRef<HTMLVideoElement | null>(null);
  const assembled = useMemo(() => assembleEpisode(project), [project]);
  const totalDurationUs = useMemo(() => timelineDuration(assembled), [assembled]);
  const covering = useMemo(() => coveringShots(assembled, playheadUs), [assembled, playheadUs]);

  // Determine which shot is currently under the playhead. During a crossfade the
  // later shot is the incoming picture.
  const currentShot = useMemo(() => {
    if (assembled.length === 0) return null;
    return covering[covering.length - 1] ?? assembled[assembled.length - 1];
  }, [assembled, covering]);
  const outgoingShot = covering.length > 1 ? covering[0] : null;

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
      const cur = useWorkbenchStore.getState().playheadUs;
      let next = cur + dtUs;

      const loop = useWorkbenchStore.getState().loopRange;
      if (loop && (contextLoopEnabled || loop.reviewId)) {
        if (next >= loop.endUs) {
          next = loop.startUs;
        }
      } else if (next >= totalDurationUs) {
        setPlayheadUs(totalDurationUs);
        setIsPlaying(false);
        return;
      }

      setPlayheadUs(next);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, totalDurationUs, contextLoopEnabled, setPlayheadUs, setIsPlaying]);

  const picUrl = toPlayableUrl(currentShot?.picture_asset?.source_path);
  const outgoingUrl = toPlayableUrl(outgoingShot?.picture_asset?.source_path);

  const isImage = currentShot?.picture_asset?.kind === "image";
  const outgoingIsImage = outgoingShot?.picture_asset?.kind === "image";

  const syncShotVideo = (
    el: HTMLVideoElement | null,
    shot: AssembledShot | null | undefined,
    image: boolean,
  ) => {
    if (!el || !shot?.picture_take || image) return;
    const offset = playheadUs - shot.timeline_start_us + shot.picture_take.trim_in_us;
    syncMedia(el, offset / 1e6, isPlaying, shot.picture_take.volume);
  };
  const syncVideo = () => {
    syncShotVideo(videoRef.current, currentShot, isImage);
    syncShotVideo(incomingVideoRef.current, outgoingShot, outgoingIsImage);
  };
  useEffect(syncVideo, [playheadUs, isPlaying, currentShot, outgoingShot, isImage, outgoingIsImage]);

  const overlapUs =
    outgoingShot && currentShot
      ? outgoingShot.timeline_start_us + outgoingShot.duration_us - currentShot.timeline_start_us
      : 0;
  const crossfadeProgress =
    outgoingShot && overlapUs > 0
      ? Math.min(1, Math.max(0, (playheadUs - currentShot!.timeline_start_us) / overlapUs))
      : 1;
  const fadeBlack = (() => {
    if (!currentShot) return 0;
    const index = assembled.findIndex((shot) => shot.shot_id === currentShot.shot_id);
    const outgoing = currentShot.transition_out;
    const incoming = assembled[index - 1]?.transition_out;
    const local = playheadUs - currentShot.timeline_start_us;
    if (outgoing.kind === "fade_black" && local >= currentShot.duration_us - outgoing.duration_us) {
      return Math.min(1, (local - (currentShot.duration_us - outgoing.duration_us)) / outgoing.duration_us);
    }
    if (incoming?.kind === "fade_black" && local < incoming.duration_us) {
      return Math.max(0, 1 - local / incoming.duration_us);
    }
    return 0;
  })();
  const subtitleStyle = normalizeSubtitleStyle(project.settings.subtitle_style);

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
    <section className="flex-1 bg-surface-950 flex flex-col items-center justify-between p-3 min-h-0 select-none">
      {/* Monitor canvas */}
      <div className="flex-1 w-full flex items-center justify-center min-h-0 [container-type:size]">
        <div
          data-shot-drop={currentShot?.shot_id}
          className={`relative bg-black rounded-lg overflow-hidden border border-surface-700/80 shadow-2xl flex items-center justify-center ${aspectClass}`}
        >
          {outgoingShot && outgoingUrl && (
            <div className="absolute inset-0" style={{ opacity: 1 - crossfadeProgress }}>
              {outgoingIsImage ? (
                <img src={outgoingUrl} alt="" className="w-full h-full object-contain" />
              ) : (
                <video
                  ref={incomingVideoRef}
                  onLoadedMetadata={syncVideo}
                  src={outgoingUrl}
                  playsInline
                  className="w-full h-full object-contain"
                />
              )}
            </div>
          )}
          {picUrl ? (
            isImage ? (
              <img
                src={picUrl}
                alt=""
                className="w-full h-full object-contain"
                style={{ opacity: outgoingShot ? crossfadeProgress : 1 }}
              />
            ) : (
              <video
                ref={videoRef}
                onLoadedMetadata={syncVideo}
                src={picUrl}
                playsInline
                className="w-full h-full object-contain"
                style={{ opacity: outgoingShot ? crossfadeProgress : 1 }}
              />
            )
          ) : (
            <div className="text-center px-3">
              <div className="text-sm font-medium text-slate-300">
                {currentShot ? `${currentShot.title} · 尚无画面` : "暂无镜头"}
              </div>
              <div className="text-xs text-slate-500 mt-1">拖入视频或图片，开始选片</div>
            </div>
          )}
          {fadeBlack > 0 && (
            <div
              data-testid="fade-black-overlay"
              className="absolute inset-0 bg-black pointer-events-none"
              style={{ opacity: fadeBlack }}
            />
          )}

          {covering.map(
            (shot) =>
              shot.voice_asset &&
              shot.voice_take && (
                <AudioClip
                  key={shot.voice_take.id}
                  clip={shot.voice_take}
                  path={shot.voice_asset.source_path}
                  startUs={shot.timeline_start_us}
                />
              ),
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
                />
              )
            );
          })}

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
            <div
              data-testid="subtitle-preview"
              className="absolute inset-x-4 text-center pointer-events-none"
              style={subtitlePreviewStyle(subtitleStyle, project.settings.height).position}
            >
              <span
                className="inline-block px-3 py-1 rounded font-medium leading-relaxed shadow"
                style={{
                  fontSize: subtitlePreviewStyle(subtitleStyle, project.settings.height).fontSize,
                  color: subtitleStyle.color,
                  textShadow: subtitlePreviewStyle(subtitleStyle, project.settings.height).textShadow,
                  background: subtitlePreviewStyle(subtitleStyle, project.settings.height).background,
                }}
              >
                {currentShot.dialogue_text}
              </span>
            </div>
          )}
          <SafeFrameOverlay
            enabled={!!project.settings.safe_frame_enabled}
            mode={project.settings.safe_frame_mode}
            aspect={project.settings.aspect}
          />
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

          <span className="ml-2 font-mono text-xs text-slate-200">
            {formatTimecode(playheadUs)}{" "}
            <span className="text-slate-500">/ {formatTimecode(totalDurationUs)}</span>
          </span>
        </div>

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
          接戏连播 ±1s
        </button>
      </div>
      <PackagingBar />
    </section>
  );
}
