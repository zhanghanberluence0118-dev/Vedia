import { SourceMonitor, type SourceSession } from "./SourceMonitor";
import { SourceSkim } from "./SourceSkim";
import { TakeNote } from "./TakeNote";
import {
  Check,
  FileText,
  Headphones,
  Mic,
  Plus,
  ScanLine,
  Star,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  XCircle,
} from "lucide-react";
import { useState } from "react";
import { errorMessage, pickAndProbeMedia, toPlayableUrl } from "../lib/api";
import { formatSec } from "../lib/time";
import { TakeComparison } from "./TakeComparison";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Shot, Take, TakeRating } from "../types/vedia";

export function VersionPool() {
  const [monitor, setMonitor] = useState<SourceSession | null>(null);
  const [comparison, setComparison] = useState<{ id: string; offset: number } | null>(null);
  const [tab, setTab] = useState<"picture" | "voice" | "script">("picture");
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);

  const attachAssetsToShot = useWorkbenchStore((s) => s.attachAssetsToShot);
  const activateTake = useWorkbenchStore((s) => s.activateTake);
  const updateTake = useWorkbenchStore((s) => s.updateTake);
  const deleteTake = useWorkbenchStore((s) => s.deleteTake);
  const updateShotText = useWorkbenchStore((s) => s.updateShotText);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const setBusy = useWorkbenchStore((s) => s.setBusy);

  const activeEp =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  let shot: Shot | null = null;
  if (activeEp && selectedShotId) {
    for (const sc of activeEp.scenes) {
      const found = sc.shots.find((s) => s.id === selectedShotId);
      if (found) {
        shot = found;
        break;
      }
    }
  }
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));

  if (!shot) {
    return (
      <aside className="w-80 bg-surface-900 border-l border-surface-700/80 flex items-center justify-center text-xs text-slate-500">
        请在左侧选择一个镜头
      </aside>
    );
  }

  const handleImport = async (slot: "picture" | "voice") => {
    try {
      setBusy("正在零拷贝探测本地素材...");
      const assets = await pickAndProbeMedia(slot === "picture" ? "video" : "audio");
      if (assets.length > 0) {
        attachAssetsToShot(shot.id, slot, assets);
        showToast("success", `已零拷贝导入 ${assets.length} 个抽卡版本`);
      }
    } catch (err) {
      showToast("error", `导入失败：${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const toggleRating = (slot: "picture" | "voice", take: Take, target: TakeRating) => {
    const next: TakeRating = take.rating === target ? "normal" : target;
    updateTake(shot.id, slot, take.id, { rating: next });
  };

  const takes = tab === "picture" ? shot.picture_takes : shot.voice_takes;
  const activeTakeId = tab === "picture" ? shot.active_picture_id : shot.active_voice_id;
  const activeTake = takes.find((t) => t.id === activeTakeId) ?? null;
  const candidate = takes.find((t) => t.id === comparison?.id);
  const candidateAsset = candidate && assetMap.get(candidate.asset_id);
  const activeAsset = activeTake ? (assetMap.get(activeTake.asset_id) ?? null) : null;

  return (
    <aside
      data-shot-drop={shot.id}
      className="w-80 bg-surface-900 border-l border-surface-700/80 flex flex-col shrink-0 select-none"
    >
      {monitor && <SourceMonitor session={monitor} close={() => setMonitor(null)} />}
      {comparison && candidate && candidateAsset && activeTake && activeAsset && (
        <TakeComparison
          current={{ take: activeTake, asset: activeAsset }}
          candidate={{ take: candidate, asset: candidateAsset }}
          fps={project.settings.fps}
          initialOffset={comparison.offset}
          close={() => setComparison(null)}
          choose={() => {
            setComparison(null);
            activateTake(shot.id, "picture", candidate.id);
          }}
        />
      )}
      {/* Header & Tabs */}
      <div className="p-2.5 border-b border-surface-700/80">
        <div className="flex items-center justify-between mb-2">
          <span className="truncate text-xs font-semibold text-slate-100">
            {shot.title} · 抽卡版本池
          </span>
          <span className="text-[10px] text-slate-400">拖入素材添加版本</span>
        </div>
        <div className="grid grid-cols-3 gap-1 bg-surface-950 p-1 rounded-lg">
          <button
            onClick={() => setTab("picture")}
            className={`py-1 rounded text-xs font-medium flex items-center justify-center gap-1 transition ${
              tab === "picture" ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Video className="w-3.5 h-3.5" />
            画面 ({shot.picture_takes.length})
          </button>
          <button
            onClick={() => setTab("voice")}
            className={`py-1 rounded text-xs font-medium flex items-center justify-center gap-1 transition ${
              tab === "voice" ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Mic className="w-3.5 h-3.5" />
            配音 ({shot.voice_takes.length})
          </button>
          <button
            onClick={() => setTab("script")}
            className={`py-1 rounded text-xs font-medium flex items-center justify-center gap-1 transition ${
              tab === "script" ? "bg-surface-700 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            台词
          </button>
        </div>
      </div>

      {/* Body */}
      {tab === "script" ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">镜头标题</label>
            <input
              value={shot.title}
              onChange={(e) => updateShotText(shot.id, { title: e.target.value })}
              className="w-full bg-surface-950 border border-surface-700 rounded px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">画面 Prompt / 分镜描述</label>
            <textarea
              rows={3}
              value={shot.picture_description}
              onChange={(e) => updateShotText(shot.id, { picture_description: e.target.value })}
              className="w-full bg-surface-950 border border-surface-700 rounded px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500 resize-none"
              placeholder="记录 AI 抽卡画面提示词或景别..."
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] text-slate-400">台词 / 旁白（自动生成字幕）</label>
              <label className="flex items-center gap-1 text-[11px] text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={shot.subtitle_enabled}
                  onChange={(e) => updateShotText(shot.id, { subtitle_enabled: e.target.checked })}
                  className="accent-indigo-500"
                />
                显示字幕
              </label>
            </div>
            <textarea
              rows={4}
              value={shot.dialogue_text}
              onChange={(e) => updateShotText(shot.id, { dialogue_text: e.target.value })}
              className="w-full bg-surface-950 border border-surface-700 rounded px-2.5 py-1.5 text-xs text-slate-100 outline-none focus:border-indigo-500 resize-none"
              placeholder="输入这镜的台词，导出 MP4 / 剪映草稿会自动带上字幕..."
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Import button */}
          <div className="p-2.5 pb-1">
            <button
              onClick={() => handleImport(tab)}
              className="w-full py-2 rounded-lg border border-dashed border-indigo-500/50 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 text-xs font-medium flex items-center justify-center gap-1.5 transition"
            >
              <Plus className="w-4 h-4" />
              {tab === "picture" ? "导入视频或图片" : "导入配音版本（可多选）"}
            </button>
          </div>

          {/* Takes grid */}
          <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2">
            {takes.length === 0 ? (
              <div className="text-center py-10 text-xs text-slate-500">
                拖到这里或左侧镜头卡片，可一次添加多个版本
              </div>
            ) : (
              <div className={tab === "picture" ? "grid grid-cols-2 gap-2" : "space-y-2"}>
                {takes.map((take) => {
                  const asset = assetMap.get(take.asset_id);
                  const isActive = take.id === activeTakeId;
                  const thumb = toPlayableUrl(asset?.thumbnail_path);
                  const dur = take.trim_out_us - take.trim_in_us;
                  const url = asset?.kind === "video" ? toPlayableUrl(asset.source_path) : null;
                  const inspect = asset && (
                    <button
                      aria-label={`打开 ${take.label} 源监视器`}
                      title={`源监视器 · ${take.label} · 独立试听与裁剪`}
                      className={
                        tab === "picture"
                          ? "absolute bottom-1 left-1 rounded text-[10px] bg-black/75 text-sky-200 hover:bg-indigo-600 hover:text-white px-1 py-0.5 flex gap-1 items-center"
                          : "rounded p-1 text-emerald-300 hover:bg-emerald-500/10"
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        const state = useWorkbenchStore.getState();
                        if (state.busyLabel) return;
                        state.setIsPlaying(false);
                        setMonitor({
                          shotId: shot.id,
                          slot: tab,
                          project,
                          take,
                          asset,
                          active: isActive,
                        });
                      }}
                    >
                      {tab === "picture" ? (
                        <>
                          <ScanLine size={11} />
                          源片
                        </>
                      ) : (
                        <Headphones size={14} />
                      )}
                    </button>
                  );

                  return (
                    <div
                      key={take.id}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && e.key === "Enter")
                          activateTake(shot.id, tab, take.id);
                      }}
                      onClick={() => activateTake(shot.id, tab, take.id)}
                      className={`group rounded-lg overflow-hidden border cursor-pointer transition ${
                        isActive
                          ? "border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/50"
                          : take.rating === "rejected"
                            ? "border-surface-800 bg-surface-950/60 opacity-50 hover:opacity-80"
                            : "border-surface-700/80 bg-surface-850 hover:border-slate-500"
                      }`}
                    >
                      {tab === "picture" && (
                        <div className="relative h-16 min-[1300px]:h-24 bg-black flex items-center justify-center overflow-hidden">
                          {thumb ? (
                            <img
                              loading="lazy"
                              src={thumb}
                              alt=""
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Video className="w-5 h-5 text-slate-600" />
                          )}
                          {url && (
                            <SourceSkim url={url} start={take.trim_in_us} end={take.trim_out_us} />
                          )}
                          {inspect}
                          <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-bold text-white">
                            {take.label}
                          </span>
                          {!isActive && activeAsset && asset && (
                            <button
                              title={`与当前版本对照 ${take.label}`}
                              className="absolute top-1 right-1 px-2 py-0.5 rounded bg-black/80 hover:bg-indigo-600 text-[11px] text-white"
                              onClick={(e) => {
                                e.stopPropagation();
                                const state = useWorkbenchStore.getState();
                                state.setIsPlaying(false);
                                const s = assembleEpisode(project).find((s) => s.shot_id === shot.id);
                                const offset = state.playheadUs - (s?.timeline_start_us ?? 0);
                                setComparison({
                                  id: take.id,
                                  offset: s && offset < s.duration_us ? offset : 0,
                                });
                              }}
                            >
                              对照
                            </button>
                          )}
                          {isActive && (
                            <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-indigo-500 text-white flex items-center justify-center">
                              <Check className="w-2.5 h-2.5" />
                            </span>
                          )}
                          <span className="absolute bottom-1 right-1 px-1 py-0.2 rounded bg-black/75 text-[10px] font-mono text-slate-200">
                            {formatSec(dur)}
                          </span>
                        </div>
                      )}

                      <div className="p-1.5 flex items-center justify-between gap-1">
                        <span className="text-[11px] text-slate-300 truncate" title={asset?.file_name}>
                          {tab === "voice" ? `${take.label} · ` : ""}
                          {asset?.file_name ?? "未知文件"}
                        </span>
                        <div className="flex items-center gap-0.5 shrink-0">
                          {tab === "voice" && inspect}
                          <TakeNote
                            take={take}
                            file={asset?.file_name ?? ""}
                            save={(note) => updateTake(shot.id, tab, take.id, { note })}
                          />
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleRating(tab, take, "starred");
                            }}
                            className={`p-0.5 rounded hover:bg-surface-700 ${
                              take.rating === "starred" ? "text-amber-400" : "text-slate-500"
                            }`}
                            title="星标候选"
                          >
                            <Star
                              className={`w-3 h-3 ${take.rating === "starred" ? "fill-amber-400" : ""}`}
                            />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleRating(tab, take, "rejected");
                            }}
                            className={`p-0.5 rounded hover:bg-surface-700 ${
                              take.rating === "rejected" ? "text-rose-400" : "text-slate-500"
                            }`}
                            title="标记淘汰"
                          >
                            <XCircle className="w-3 h-3" />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteTake(shot.id, tab, take.id);
                            }}
                            className="p-0.5 rounded hover:bg-rose-500/20 text-slate-500 hover:text-rose-400"
                            title="移除此版本"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      {take.note && (
                        <p title={take.note} className="truncate text-[11px] text-sky-200 px-2 pb-1.5">
                          {take.note}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Active Take quick trim & single-clip volume */}
          {activeTake && activeAsset && (
            <div className="p-2 border-t border-surface-700/80 bg-surface-950/70 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-200">当前 {activeTake.label} 粗剪与音量</span>
                <span className="font-mono text-indigo-300">
                  {formatSec(activeTake.trim_out_us - activeTake.trim_in_us)}
                </span>
              </div>

              {/* In / Out sliders */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>头裁剪 (入点)</span>
                  <span className="font-mono">{formatSec(activeTake.trim_in_us)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, activeTake.trim_out_us - 100_000)}
                  step={1000}
                  value={activeTake.trim_in_us}
                  onChange={(e) =>
                    updateTake(shot.id, tab, activeTake.id, {
                      trim_in_us: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500 h-1"
                />

                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>尾裁剪 (出点)</span>
                  <span className="font-mono">{formatSec(activeTake.trim_out_us)}</span>
                </div>
                <input
                  type="range"
                  min={Math.min(activeAsset.duration_us, activeTake.trim_in_us + 100_000)}
                  max={activeAsset.duration_us}
                  step={1000}
                  value={activeTake.trim_out_us}
                  onChange={(e) =>
                    updateTake(shot.id, tab, activeTake.id, {
                      trim_out_us: Number(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500 h-1"
                />
              </div>

              {/* Single-clip volume */}
              <div className="pt-1 border-t border-surface-800">
                <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                  <span className="flex items-center gap-1">
                    <button
                      aria-label="单段静音"
                      title={activeTake.muted ? "取消单段静音" : "单段静音"}
                      aria-pressed={!!activeTake.muted}
                      onClick={() =>
                        updateTake(shot.id, tab, activeTake.id, { muted: !activeTake.muted })
                      }
                      className="rounded p-0.5 text-emerald-400 hover:bg-surface-700 aria-pressed:text-rose-300"
                    >
                      {activeTake.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                    </button>
                    单段音量{activeTake.muted ? " · 静音" : ""}
                  </span>
                  <span className="font-mono text-slate-200">
                    {Math.round(activeTake.volume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  aria-label="单段音量"
                  value={activeTake.volume}
                  onChange={(e) =>
                    updateTake(shot.id, tab, activeTake.id, {
                      volume: Number(e.target.value),
                    })
                  }
                  className="w-full accent-emerald-500 h-1"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
