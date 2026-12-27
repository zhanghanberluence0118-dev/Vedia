import { memo } from "react";
import { ArrowDown, ArrowUp, Copy, Mic, Star, Trash2, Video } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Shot } from "../types/vedia";

// Fixed only in long lists. Two text lines fit alongside the 56px thumbnail.
export const CARD_HEIGHT = 101;

type Props = {
  shot: Shot;
  sceneNumber: number;
  assetMap: Map<string, Asset>;
  isSelected: boolean;
  top?: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
};

export const SidebarShotCard = memo(function SidebarShotCard({
  shot,
  sceneNumber,
  assetMap,
  isSelected,
  top,
  canMoveUp,
  canMoveDown,
}: Props) {
  const { selectShot, duplicateShot: duplicate, moveShot, deleteShot } = useWorkbenchStore.getState();
  const tabIndex = top != null && !isSelected ? -1 : undefined;
  const activePic = shot.picture_takes.find((t) => t.id === shot.active_picture_id);
  const picAsset = activePic ? assetMap.get(activePic.asset_id) : null;
  const thumbUrl = toPlayableUrl(picAsset?.thumbnail_path);
  const starred = shot.picture_takes.some((t) => t.rating === "starred");

  return (
    <div
      role="group"
      aria-label={`第 ${sceneNumber} 场 · ${shot.title}`}
      aria-current={isSelected || undefined}
      style={
        top == null ? undefined : { position: "absolute", left: 0, right: 0, top, height: CARD_HEIGHT }
      }
      data-shot-drop={shot.id}
      onClick={(e) => {
        e.currentTarget.closest<HTMLElement>("[data-sidebar-scroll]")?.focus({ preventScroll: true });
        selectShot(shot.id);
      }}
      className={`group rounded-lg p-2 cursor-pointer border transition ${
        isSelected
          ? "bg-indigo-500/15 border-indigo-500/60"
          : "bg-surface-850 border-transparent hover:border-surface-700 hover:bg-surface-800"
      }`}
    >
      <div className="flex items-start gap-2">
        {/* Mini thumbnail */}
        <div className="w-11 h-14 rounded bg-surface-950 border border-surface-700/80 overflow-hidden shrink-0 flex items-center justify-center">
          {thumbUrl ? (
            <img loading="lazy" src={thumbUrl} alt="" className="w-full h-full object-cover" />
          ) : (
            <Video className="w-4 h-4 text-slate-600" />
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-medium text-slate-100 truncate">{shot.title}</span>
            <div className="flex items-center gap-1 shrink-0">
              {starred && <Star className="w-3 h-3 text-amber-400 fill-amber-400" />}
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded font-mono ${
                  shot.picture_takes.length > 0
                    ? "bg-indigo-500/20 text-indigo-300"
                    : "bg-surface-800 text-slate-500"
                }`}
              >
                {shot.picture_takes.length}v
              </span>
              {shot.active_voice_id && <Mic className="w-3 h-3 text-emerald-400" />}
            </div>
          </div>

          <p className="text-[11px] text-slate-400 line-clamp-2 mt-1 leading-snug">
            {shot.dialogue_text || shot.picture_description || "点击右侧导入抽卡版本..."}
          </p>
        </div>
      </div>

      {/* Hover quick reorder/delete */}
      <div className="flex items-center gap-1 mt-1.5 pt-1 border-t border-surface-700/50 text-[10px] text-slate-400">
        <span className="mr-auto font-mono">
          {String(sceneNumber).padStart(2, "0")} / {String(shot.number).padStart(2, "0")}
        </span>
        <button
          tabIndex={tabIndex}
          className="p-0.5 hover:text-white"
          title="复制镜头及版本"
          onClick={(e) => {
            e.stopPropagation();
            duplicate(shot.id);
          }}
        >
          <Copy size={12} />
        </button>
        <button
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation();
            moveShot(shot.id, -1);
          }}
          disabled={!canMoveUp}
          className="p-0.5 rounded hover:bg-surface-700 text-slate-400 disabled:opacity-25"
          title="上移镜头"
        >
          <ArrowUp className="w-3 h-3" />
        </button>
        <button
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation();
            moveShot(shot.id, 1);
          }}
          disabled={!canMoveDown}
          className="p-0.5 rounded hover:bg-surface-700 text-slate-400 disabled:opacity-25"
          title="下移镜头"
        >
          <ArrowDown className="w-3 h-3" />
        </button>
        <button
          tabIndex={tabIndex}
          onClick={(e) => {
            e.stopPropagation();
            deleteShot(shot.id);
          }}
          className="p-0.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400"
          title="删除镜头"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
});
