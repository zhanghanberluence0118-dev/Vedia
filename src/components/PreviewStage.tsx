import { AudioClip, syncMedia } from "./AudioClip";
import { Pause, Play, Repeat, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toPlayableUrl } from "../lib/api";
import {
  duckGainAt,
  episodeMix,
  loudnessGain,
  previewClipVolume,
  trackAudible,
  voiceIntervals,
} from "../lib/audioMix";
import { measureAssetLoudness } from "../lib/loudness";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";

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
  const assembled = useMemo(() => assembleEpisode(project), [project]);
  const mix = episodeMix(episode);
  const intervals = useMemo(() => voiceIntervals(project, assembled), [project, assembled]);
  const [loudness, setLoudness] = useState<Record<string, number>>({});
  const totalDurationUs = useMemo(
    () => assembled.reduce((acc, s) => acc + s.duration_us, 0),
    [assembled],
  );

  // Determine which shot is currently under the playhead
  const currentShot = useMemo(() => {
    if (assembled.length === 0) return null;
    const found = assembled.find(
      (s) => playheadUs >= s.timeline_start_us && playheadUs < s.timeline_start_us + s.duration_us,
    );
    return found ?? assembled[assembled.length - 1];
  }, [assembled, playheadUs]);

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

  const isImage = currentShot?.picture_asset?.kind === "image";

  useEffect(() => {
    if (!mix.voice_loudness_enabled) return;
    let cancelled = false;
    const jobs = assembled
      .filter((shot) => shot.voice_asset && shot.voice_take)
      .map(async (shot) => {
        const asset = shot.voice_asset!;
        const value = await measureAssetLoudness(asset.id, asset.source_path);
        return value == null ? null : ([asset.id, value] as const);
      });
    void Promise.all(jobs).then((rows) => {
      if (cancelled) return;
      setLoudness((prev) => {
        const next = { ...prev };
        for (const row of rows) if (row) next[row[0]] = row[1];
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [assembled, mix.voice_loudness_enabled]);

  const pictureAudible = trackAudible(mix, mix.picture);
  const voiceAudible = trackAudible(mix, mix.voice);
  const bgmAudible = trackAudible(mix, mix.bgm);
  const voiceGain =
    mix.voice_loudness_enabled && currentShot?.voice_asset
      ? loudnessGain(loudness[currentShot.voice_asset.id], mix.voice_loudness_target_lufs)
      : 1;
  const bgmDuck = duckGainAt(mix, intervals, playheadUs);

  const syncVideo = () => {
    if (!videoRef.current || !currentShot?.picture_take || isImage) return;
    const offset = playheadUs - currentShot.timeline_start_us + currentShot.picture_take.trim_in_us;
    const volume = pictureAudible ? currentShot.picture_take.volume : 0;
    syncMedia(videoRef.current, offset / 1e6, isPlaying, volume);
  };
  useEffect(syncVideo, [playheadUs, isPlaying, currentShot, isImage, pictureAudible]);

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
          {picUrl ? (
            isImage ? (
              <img src={picUrl} alt="" className="w-full h-full object-contain" />
            ) : (
              <video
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
            </div>
          )}

          {voiceAudible && currentShot?.voice_asset && currentShot.voice_take && (
            <AudioClip
              key={currentShot.voice_take.id}
              clip={currentShot.voice_take}
              path={currentShot.voice_asset.source_path}
              startUs={currentShot.timeline_start_us}
              volume={previewClipVolume(currentShot.voice_take.volume, voiceGain)}
            />
          )}
          {bgmAudible &&
            episode?.bgm_clips.map((clip) => {
              const asset = project.assets.find((a) => a.id === clip.asset_id);
              return (
                asset &&
                !clip.muted && (
                  <AudioClip
                    key={clip.id}
                    clip={clip}
                    path={asset.source_path}
                    startUs={clip.timeline_start_us}
                    volume={previewClipVolume(clip.volume, bgmDuck)}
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
            <div className="absolute bottom-5 inset-x-4 text-center pointer-events-none">
              <span className="inline-block px-3 py-1 rounded bg-black/70 text-white text-sm font-medium leading-relaxed shadow">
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
    </section>
  );
}
