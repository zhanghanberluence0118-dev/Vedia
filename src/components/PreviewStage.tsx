import { AudioClip, syncMedia } from "./AudioClip";
import { Pause, Play, Repeat, SkipBack, SkipForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  errorMessage,
  inspectPreview,
  isTauriEnv,
  preparePreviewProxy,
  toPlayableUrl,
} from "../lib/api";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";

export function PreviewStage() {
  const project = useWorkbenchStore((s) => s.project);
  const episode = project.episodes.find((e) => e.id === project.active_episode_id);
  const playheadUs = useWorkbenchStore((s) => s.playheadUs);
  const isPlaying = useWorkbenchStore((s) => s.isPlaying);
  const shuttleRate = useWorkbenchStore((s) => s.shuttleRate);
  const contextLoopEnabled = useWorkbenchStore((s) => s.contextLoopEnabled);

  const setPlayheadUs = useWorkbenchStore((s) => s.setPlayheadUs);
  const setIsPlaying = useWorkbenchStore((s) => s.setIsPlaying);
  const toggleContextLoop = useWorkbenchStore((s) => s.toggleContextLoop);
  const selectShot = useWorkbenchStore((s) => s.selectShot);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const assembled = useMemo(() => assembleEpisode(project), [project]);
  const totalDurationUs = useMemo(
    () => assembled.reduce((acc, s) => acc + s.duration_us, 0),
    [assembled],
  );

  const currentShot = useMemo(() => {
    if (assembled.length === 0) return null;
    const found = assembled.find(
      (s) => playheadUs >= s.timeline_start_us && playheadUs < s.timeline_start_us + s.duration_us,
    );
    return found ?? assembled[assembled.length - 1];
  }, [assembled, playheadUs]);

  const sourcePath = currentShot?.picture_asset?.source_path ?? null;
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewNote, setPreviewNote] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);

  useEffect(() => {
    setPreviewPath(null);
    setPreviewNote(null);
    setPreviewFailed(false);
    setPreviewBusy(false);
    if (!sourcePath || currentShot?.picture_asset?.kind === "image") return;
    let cancelled = false;
    inspectPreview(sourcePath)
      .then((info) => {
        if (!cancelled && info && !info.likely_webview_playable) setPreviewNote(info.diagnostic);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sourcePath, currentShot?.picture_asset?.kind]);

  const requestProxy = async (reason: string) => {
    if (!sourcePath || previewBusy) return;
    if (!isTauriEnv()) {
      setPreviewFailed(true);
      setPreviewNote(reason + " 浏览器预览无法转码，请使用桌面版生成轻量预览。");
      return;
    }
    setPreviewBusy(true);
    setPreviewNote("正在生成轻量预览，原片不会被改写…");
    try {
      const result = await preparePreviewProxy(sourcePath);
      setPreviewPath(result.preview_path);
      setPreviewFailed(false);
      setPreviewNote(
        result.reused ? "已使用缓存的轻量预览。" : "已生成轻量预览，可在工程管理中清理缓存。",
      );
    } catch (err) {
      setPreviewFailed(true);
      setPreviewNote("预览失败：" + errorMessage(err));
      showToast("error", "无法生成预览代理：" + errorMessage(err));
    } finally {
      setPreviewBusy(false);
    }
  };

  useEffect(() => {
    if (playheadUs > totalDurationUs || (!totalDurationUs && isPlaying)) {
      setIsPlaying(false);
      setPlayheadUs(totalDurationUs);
    }
  }, [playheadUs, totalDurationUs, isPlaying, setIsPlaying, setPlayheadUs]);

  useEffect(() => {
    if (!isPlaying || totalDurationUs <= 0) return;
    let lastTs = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const dtUs = Math.round((now - lastTs) * 1000);
      lastTs = now;
      const state = useWorkbenchStore.getState();
      const rate = state.shuttleRate || 1;
      const cur = state.playheadUs;
      let next = cur + Math.round(dtUs * rate);

      const loop = state.loopRange;
      if (loop && (contextLoopEnabled || loop.reviewId) && rate > 0) {
        if (next >= loop.endUs) next = loop.startUs;
      } else if (rate >= 0 && next >= totalDurationUs) {
        setPlayheadUs(totalDurationUs);
        setIsPlaying(false);
        return;
      } else if (rate < 0 && next <= 0) {
        setPlayheadUs(0);
        setIsPlaying(false);
        return;
      }

      setPlayheadUs(next);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, totalDurationUs, contextLoopEnabled, setPlayheadUs, setIsPlaying]);

  const picUrl = toPlayableUrl(previewPath ?? sourcePath);
  const isImage = currentShot?.picture_asset?.kind === "image";

  const syncVideo = () => {
    if (!videoRef.current || !currentShot?.picture_take || isImage) return;
    const offset = playheadUs - currentShot.timeline_start_us + currentShot.picture_take.trim_in_us;
    syncMedia(
      videoRef.current,
      offset / 1e6,
      isPlaying,
      currentShot.picture_take.volume,
      shuttleRate || 1,
    );
  };
  useEffect(syncVideo, [playheadUs, isPlaying, currentShot, isImage, shuttleRate, previewPath]);

  const stepShot = (dir: -1 | 1) => {
    if (!currentShot) return;
    const idx = assembled.findIndex((s) => s.shot_id === currentShot.shot_id);
    const next = assembled[idx + dir];
    if (next) selectShot(next.shot_id, true);
  };

  const aspectClass =
    project.settings.aspect === "9:16"
      ? "aspect-[9/16] h-full"
      : project.settings.aspect === "1:1"
        ? "aspect-square h-[min(100cqw,100cqh)]"
        : "aspect-video w-[min(100cqw,177.777cqh)]";

  const rateLabel =
    shuttleRate === 0 ? "" : shuttleRate === 1 ? "" : `${shuttleRate > 0 ? "" : "◀ "}${Math.abs(shuttleRate)}×`;

  return (
    <section className="flex-1 bg-surface-950 flex flex-col items-center justify-between p-3 min-h-0 select-none">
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
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  if (!el.videoWidth) {
                    void requestProxy("系统预览读到了空画面。");
                    return;
                  }
                  syncVideo();
                }}
                onError={() => {
                  void requestProxy("当前素材无法被系统预览直接解码。");
                }}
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

          {(previewNote || previewFailed) && (
            <div className="absolute inset-x-3 bottom-12 rounded bg-black/80 border border-amber-400/40 px-3 py-2 text-[11px] text-amber-100">
              <div>{previewNote}</div>
              {sourcePath && !previewPath && (
                <button
                  className="mt-1 text-indigo-300 hover:text-white"
                  disabled={previewBusy}
                  onClick={() => void requestProxy("手动生成轻量预览。")}
                >
                  {previewBusy ? "正在转码…" : "生成轻量预览"}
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
                />
              )
            );
          })}

          {currentShot && (
            <div className="absolute top-2.5 left-2.5 max-w-[90%] truncate px-2 py-0.5 rounded bg-black/65 backdrop-blur text-[11px] text-slate-200 border border-white/10">
              S{currentShot.scene_number} · {currentShot.title}
              {currentShot.picture_take && (
                <span className="ml-1.5 text-indigo-300 font-semibold">
                  {currentShot.picture_take.label}
                </span>
              )}
              {previewPath && <span className="ml-1.5 text-amber-200">轻量预览</span>}
            </div>
          )}

          {currentShot && currentShot.subtitle_enabled && currentShot.dialogue_text.trim() && (
            <div className="absolute bottom-5 inset-x-4 text-center pointer-events-none">
              <span className="inline-block px-3 py-1 rounded bg-black/70 text-white text-sm font-medium leading-relaxed shadow">
                {currentShot.dialogue_text}
              </span>
            </div>
          )}
        </div>
      </div>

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
            title="播放 / 暂停 (Space)　J K L 穿梭"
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
            {rateLabel && <span className="ml-2 text-indigo-300">{rateLabel}</span>}
          </span>
        </div>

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
