import { Music, Plus, Trash2, Volume2, VolumeX } from "lucide-react";
import { useMemo } from "react";
import { pickAndProbeMedia, toPlayableUrl } from "../lib/api";
import { formatSec } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";

const PX_PER_SEC = 56;

export function RoughTimeline() {
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);
  const playheadUs = useWorkbenchStore((s) => s.playheadUs);
  const selectShot = useWorkbenchStore((s) => s.selectShot);
  const setPlayheadUs = useWorkbenchStore((s) => s.setPlayheadUs);
  const addBgmAssets = useWorkbenchStore((s) => s.addBgmAssets);
  const updateBgm = useWorkbenchStore((s) => s.updateBgm);
  const deleteBgm = useWorkbenchStore((s) => s.deleteBgm);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const activeEp =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  const assembled = useMemo(() => assembleEpisode(project), [project]);
  const totalDurationUs = useMemo(
    () => Math.max(5_000_000, assembled.reduce((acc, s) => acc + s.duration_us, 0)),
    [assembled]
  );

  const totalWidthPx = Math.max(760, Math.ceil((totalDurationUs / 1_000_000) * PX_PER_SEC) + 80);
  const playheadLeftPx = (playheadUs / 1_000_000) * PX_PER_SEC;

  const handleRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    const us = Math.round((x / PX_PER_SEC) * 1_000_000);
    setPlayheadUs(Math.min(totalDurationUs, us));
  };

  const handleAddBgm = async () => {
    try {
      const assets = await pickAndProbeMedia("audio");
      if (assets.length > 0) {
        addBgmAssets(assets);
        showToast("success", `已添加 BGM：${assets[0].file_name}`);
      }
    } catch (err) {
      showToast("error", `添加 BGM 失败：${String(err)}`);
    }
  };

  const secTicks = useMemo(() => {
    const count = Math.ceil(totalDurationUs / 1_000_000) + 1;
    return Array.from({ length: count }, (_, i) => i);
  }, [totalDurationUs]);

  return (
    <section className="h-56 bg-surface-900 border-t border-surface-700/80 flex flex-col shrink-0 select-none">
      {/* Header strip */}
      <div className="h-8 px-3 border-b border-surface-700/70 flex items-center justify-between text-[11px] text-slate-400">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-slate-200">极简粗剪时间线</span>
          <span>共 {assembled.length} 镜 · {formatSec(totalDurationUs)}</span>
        </div>
        <div className="flex items-center gap-3 text-[10px]">
          <span>快捷键：Space 播放 · ←/→ 切镜 · 1~9 秒切抽卡版本 · Cmd+Z 撤销</span>
          <button
            onClick={handleAddBgm}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-surface-800 hover:bg-surface-700 text-amber-300 border border-surface-700 transition"
          >
            <Plus className="w-3 h-3" />
            添加 BGM
          </button>
        </div>
      </div>

      {/* Tracks container */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left track labels */}
        <div className="w-24 bg-surface-950/60 border-r border-surface-700/70 flex flex-col shrink-0 text-[11px] text-slate-400">
          <div className="h-6 border-b border-surface-800 px-2 flex items-center text-[10px] text-slate-500">
            时间标尺
          </div>
          <div className="h-14 border-b border-surface-800 px-2 flex items-center font-medium text-slate-200">
            主画面
          </div>
          <div className="h-9 border-b border-surface-800 px-2 flex items-center text-emerald-300">
            配音轨
          </div>
          <div className="h-9 border-b border-surface-800 px-2 flex items-center text-amber-300">
            BGM 轨
          </div>
          <div className="h-8 px-2 flex items-center text-sky-300">台词字幕</div>
        </div>

        {/* Scrollable timeline tracks */}
        <div className="flex-1 overflow-x-auto overflow-y-hidden relative">
          <div style={{ width: `${totalWidthPx}px` }} className="relative h-full">
            {/* Ruler */}
            <div
              onClick={handleRulerClick}
              className="h-6 border-b border-surface-800 relative cursor-pointer bg-surface-950/40"
            >
              {secTicks.map((sec) => (
                <div
                  key={sec}
                  style={{ left: `${sec * PX_PER_SEC}px` }}
                  className="absolute top-0 bottom-0 border-l border-surface-700/60 pl-1 text-[10px] font-mono text-slate-500"
                >
                  {sec}s
                </div>
              ))}
            </div>

            {/* Picture track */}
            <div className="h-14 border-b border-surface-800 relative flex items-center py-1">
              {assembled.map((shot) => {
                const left = (shot.timeline_start_us / 1_000_000) * PX_PER_SEC;
                const width = Math.max(32, (shot.duration_us / 1_000_000) * PX_PER_SEC - 2);
                const selected = shot.shot_id === selectedShotId;
                const thumb = toPlayableUrl(shot.picture_asset?.thumbnail_path);

                return (
                  <div
                    key={shot.shot_id}
                    onClick={() => selectShot(shot.shot_id, true)}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    className={`absolute top-1 bottom-1 rounded overflow-hidden border cursor-pointer transition flex items-center ${
                      selected
                        ? "border-indigo-400 ring-1 ring-indigo-500/60 bg-indigo-950/70"
                        : "border-surface-700 bg-surface-800 hover:border-slate-500"
                    }`}
                  >
                    {thumb && (
                      <img
                        src={thumb}
                        alt=""
                        className="absolute inset-0 w-full h-full object-cover opacity-45 pointer-events-none"
                      />
                    )}
                    <div className="relative z-10 px-2 py-0.5 w-full flex items-center justify-between gap-1 bg-gradient-to-r from-black/65 via-black/30 to-transparent h-full">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-white truncate">
                          {shot.title}
                        </div>
                        <div className="text-[10px] text-slate-300 font-mono truncate">
                          {shot.picture_take ? shot.picture_take.label : "待抽卡"} ·{" "}
                          {formatSec(shot.duration_us)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Voice track */}
            <div className="h-9 border-b border-surface-800 relative py-1">
              {assembled.map((shot) => {
                if (!shot.voice_take || !shot.voice_asset) return null;
                const left = (shot.timeline_start_us / 1_000_000) * PX_PER_SEC;
                const dur = Math.max(100_000, shot.voice_take.trim_out_us - shot.voice_take.trim_in_us);
                const width = Math.max(28, (dur / 1_000_000) * PX_PER_SEC - 2);
                return (
                  <div
                    key={`v-${shot.shot_id}`}
                    onClick={() => selectShot(shot.shot_id, true)}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    className="absolute top-1 bottom-1 rounded bg-emerald-600/25 border border-emerald-500/40 px-1.5 flex items-center justify-between text-[10px] text-emerald-200 cursor-pointer truncate"
                  >
                    <span className="truncate">{shot.voice_asset.file_name}</span>
                    <span className="font-mono ml-1 shrink-0">
                      {Math.round(shot.voice_take.volume * 100)}%
                    </span>
                  </div>
                );
              })}
            </div>

            {/* BGM track */}
            <div className="h-9 border-b border-surface-800 relative py-1">
              {activeEp?.bgm_clips.map((bgm) => {
                const left = (bgm.timeline_start_us / 1_000_000) * PX_PER_SEC;
                const dur = Math.max(500_000, bgm.trim_out_us - bgm.trim_in_us);
                const width = Math.max(120, (dur / 1_000_000) * PX_PER_SEC);
                return (
                  <div
                    key={bgm.id}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    className={`absolute top-1 bottom-1 rounded px-2 flex items-center justify-between gap-2 text-[10px] border ${
                      bgm.muted
                        ? "bg-surface-800/70 border-surface-700 text-slate-500"
                        : "bg-amber-500/20 border-amber-500/40 text-amber-200"
                    }`}
                  >
                    <div className="flex items-center gap-1 min-w-0">
                      <Music className="w-3 h-3 shrink-0" />
                      <span className="truncate">{bgm.label}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => updateBgm(bgm.id, { muted: !bgm.muted })}
                        className="hover:text-white"
                        title="静音/取消静音"
                      >
                        {bgm.muted ? (
                          <VolumeX className="w-3 h-3" />
                        ) : (
                          <Volume2 className="w-3 h-3" />
                        )}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={bgm.volume}
                        onChange={(e) => updateBgm(bgm.id, { volume: Number(e.target.value) })}
                        className="w-16 accent-amber-400 h-1"
                        title={`BGM 音量 ${Math.round(bgm.volume * 100)}%`}
                      />
                      <button
                        onClick={() => deleteBgm(bgm.id)}
                        className="hover:text-rose-400"
                        title="删除 BGM"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Subtitle track */}
            <div className="h-8 relative py-1">
              {assembled.map((shot) => {
                if (!shot.subtitle_enabled || !shot.dialogue_text.trim()) return null;
                const left = (shot.timeline_start_us / 1_000_000) * PX_PER_SEC;
                const width = Math.max(32, (shot.duration_us / 1_000_000) * PX_PER_SEC - 2);
                return (
                  <div
                    key={`sub-${shot.shot_id}`}
                    onClick={() => selectShot(shot.shot_id, true)}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    className="absolute top-1 bottom-1 rounded bg-sky-500/20 border border-sky-500/40 px-1.5 flex items-center text-[10px] text-sky-200 truncate cursor-pointer"
                    title={shot.dialogue_text}
                  >
                    {shot.dialogue_text}
                  </div>
                );
              })}
            </div>

            {/* Playhead line */}
            <div
              style={{ left: `${playheadLeftPx}px` }}
              className="absolute top-0 bottom-0 w-0.5 bg-rose-500 pointer-events-none z-20"
            >
              <div className="w-2.5 h-2.5 -ml-[4px] bg-rose-500 rotate-45 -mt-1" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
