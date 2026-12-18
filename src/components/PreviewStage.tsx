import { Pause, Play, Repeat, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { toPlayableUrl } from "../lib/api";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";

export function PreviewStage() {
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);
  const playheadUs = useWorkbenchStore((s) => s.playheadUs);
  const isPlaying = useWorkbenchStore((s) => s.isPlaying);
  const contextLoopEnabled = useWorkbenchStore((s) => s.contextLoopEnabled);
  const contextLoopTrigger = useWorkbenchStore((s) => s.contextLoopTrigger);

  const setPlayheadUs = useWorkbenchStore((s) => s.setPlayheadUs);
  const setIsPlaying = useWorkbenchStore((s) => s.setIsPlaying);
  const toggleContextLoop = useWorkbenchStore((s) => s.toggleContextLoop);
  const selectShot = useWorkbenchStore((s) => s.selectShot);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const voiceRef = useRef<HTMLAudioElement | null>(null);
  const loopRangeRef = useRef<{ startUs: number; endUs: number } | null>(null);

  const assembled = useMemo(() => assembleEpisode(project), [project]);
  const totalDurationUs = useMemo(
    () => assembled.reduce((acc, s) => acc + s.duration_us, 0),
    [assembled]
  );

  // Determine which shot is currently under the playhead
  const currentShot = useMemo(() => {
    if (assembled.length === 0) return null;
    const found = assembled.find(
      (s) => playheadUs >= s.timeline_start_us && playheadUs < s.timeline_start_us + s.duration_us
    );
    return found ?? assembled[assembled.length - 1];
  }, [assembled, playheadUs]);

  // Killer feature: when switching takes with contextLoopEnabled, auto-play [prev 1s .. next 1s]
  useEffect(() => {
    if (contextLoopTrigger === 0 || !selectedShotId) return;
    const shot = assembled.find((s) => s.shot_id === selectedShotId);
    if (!shot) return;
    const startUs = Math.max(0, shot.timeline_start_us - 1_000_000);
    const endUs = Math.min(totalDurationUs, shot.timeline_start_us + shot.duration_us + 1_000_000);
    loopRangeRef.current = { startUs, endUs };
    setPlayheadUs(startUs);
    setIsPlaying(true);
  }, [contextLoopTrigger]); // eslint-disable-line react-hooks/exhaustive-deps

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

      const loop = loopRangeRef.current;
      if (loop && contextLoopEnabled) {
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
  const voiceUrl = toPlayableUrl(currentShot?.voice_asset?.source_path);
  const isImage = currentShot?.picture_asset?.kind === "image";

  // Sync <video> element with playhead & single-clip volume
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !currentShot || !currentShot.picture_take || isImage) return;
    const localOffsetSec =
      (playheadUs - currentShot.timeline_start_us + currentShot.picture_take.trim_in_us) /
      1_000_000;
    if (Math.abs(el.currentTime - localOffsetSec) > 0.18) {
      el.currentTime = Math.max(0, localOffsetSec);
    }
    el.volume = Math.min(1, Math.max(0, currentShot.picture_take.volume));
    if (isPlaying && el.paused) {
      el.play().catch(() => {});
    } else if (!isPlaying && !el.paused) {
      el.pause();
    }
  }, [playheadUs, isPlaying, currentShot, isImage]);

  // Sync <audio> voice-over element with playhead & single-clip volume
  useEffect(() => {
    const el = voiceRef.current;
    if (!el || !currentShot || !currentShot.voice_take) return;
    const localOffsetSec =
      (playheadUs - currentShot.timeline_start_us + currentShot.voice_take.trim_in_us) / 1_000_000;
    if (Math.abs(el.currentTime - localOffsetSec) > 0.18) {
      el.currentTime = Math.max(0, localOffsetSec);
    }
    el.volume = Math.min(1, Math.max(0, currentShot.voice_take.volume));
    if (isPlaying && el.paused) {
      el.play().catch(() => {});
    } else if (!isPlaying && !el.paused) {
      el.pause();
    }
  }, [playheadUs, isPlaying, currentShot]);

  const stepShot = (dir: -1 | 1) => {
    if (!currentShot) return;
    const idx = assembled.findIndex((s) => s.shot_id === currentShot.shot_id);
    const next = assembled[idx + dir];
    if (next) {
      loopRangeRef.current = null;
      selectShot(next.shot_id, true);
    }
  };

  const aspectClass =
    project.settings.aspect === "9:16"
      ? "aspect-[9/16] h-full max-h-[420px]"
      : project.settings.aspect === "1:1"
      ? "aspect-square h-full max-h-[420px]"
      : "aspect-video w-full max-w-[740px]";

  return (
    <section className="flex-1 bg-surface-950 flex flex-col items-center justify-between p-3 min-h-0 select-none">
      {/* Monitor canvas */}
      <div className="flex-1 w-full flex items-center justify-center min-h-0">
        <div
          className={`relative bg-black rounded-lg overflow-hidden border border-surface-700/80 shadow-2xl flex items-center justify-center ${aspectClass}`}
        >
          {picUrl ? (
            isImage ? (
              <img src={picUrl} alt="" className="w-full h-full object-contain" />
            ) : (
              <video
                ref={videoRef}
                src={picUrl}
                playsInline
                className="w-full h-full object-contain"
              />
            )
          ) : (
            <div className="text-center px-6">
              <div className="text-sm font-medium text-slate-300">
                {currentShot ? `${currentShot.title} · 尚无画面` : "暂无镜头"}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                在右侧「抽卡版本池」点击导入本地视频（零拷贝秒读）
              </div>
            </div>
          )}

          {voiceUrl && <audio ref={voiceRef} src={voiceUrl} />}

          {/* Current shot badge */}
          {currentShot && (
            <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-black/65 backdrop-blur text-[11px] text-slate-200 border border-white/10">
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
              loopRangeRef.current = null;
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
          切版本接戏连播 (±1s)
        </button>
      </div>
    </section>
  );
}
