import { memo, type MouseEvent } from "react";
import { ArrowDown, ArrowUp, Copy, Layers, Mic, Star, Trash2, Video } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { shotLength } from "../lib/cuts";
import { formatSec } from "../lib/time";
import type { Asset, Shot } from "../types/vedia";
import { LibraryThumbnail } from "./LibraryControls";

export const CARD_HEIGHT = 76;
export type ShotAction = "duplicate" | "up" | "down" | "delete";

type Props = {
  shot: Shot;
  sceneNumber: number;
  assetMap: Map<string, Asset>;
  isSelected: boolean;
  inSelection: boolean;
  contextual: boolean;
  top: number;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onSelect: (id: string, e: MouseEvent<HTMLElement>) => void;
  onMenu: (id: string, e: MouseEvent<HTMLElement>) => void;
  onAction: (id: string, action: ShotAction) => void;
};

const commands = [
  ["duplicate", "复制镜头及版本", Copy],
  ["up", "上移镜头", ArrowUp],
  ["down", "下移镜头", ArrowDown],
  ["delete", "删除镜头", Trash2],
] as const;

export const SidebarShotCard = memo(function SidebarShotCard({
  shot,
  sceneNumber,
  assetMap,
  isSelected,
  inSelection,
  contextual,
  top,
  canMoveUp,
  canMoveDown,
  onSelect,
  onMenu,
  onAction,
}: Props) {
  const picture = shot.picture_takes.find((t) => t.id === shot.active_picture_id);
  const voice = shot.voice_takes.find((t) => t.id === shot.active_voice_id);
  const asset = picture && assetMap.get(picture.asset_id);
  const thumbnail = toPlayableUrl(asset?.thumbnail_path);
  const starred =
    shot.picture_takes.some((t) => t.rating === "starred") ||
    shot.voice_takes.some((t) => t.rating === "starred");
  const line = shot.dialogue_text.trim() || shot.picture_description.trim();
  const address = String(sceneNumber).padStart(2, "0") + " / " + String(shot.number).padStart(2, "0");
  const format =
    asset && asset.height && asset.width && asset.height > asset.width ? "portrait" : "wide";

  return (
    <div
      role="group"
      aria-label={`第 ${sceneNumber} 场 · ${shot.title}${inSelection && !isSelected ? " · 已选" : ""}`}
      aria-current={isSelected || undefined}
      style={{ top, height: CARD_HEIGHT }}
      data-shot-drop={shot.id}
      data-selected={inSelection || undefined}
      data-contextual={contextual || undefined}
      className="shot-row"
      onContextMenu={(e) => onMenu(shot.id, e)}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button")) onSelect(shot.id, e);
      }}
    >
      <span className="shot-still" data-format={format}>
        <LibraryThumbnail
          url={thumbnail}
          fallback={<Video size={18} aria-label={picture ? "暂无缩略图" : "缺画面"} />}
        />
      </span>
      <div className="shot-copy">
        <div className="shot-title">
          <span className="truncate" title={shot.title}>
            {shot.title}
          </span>
          {starred && <Star size={13} fill="currentColor" aria-label="有星标" />}
        </div>
        <p className="truncate" title={line}>
          {line || "拖入画面或配音"}
        </p>
        <div className="shot-meta">
          <span title="场次 / 镜号">{address}</span>
          {picture && <span className="shot-time">{formatSec(shotLength(shot, picture, voice))}</span>}
          <span className="shot-sources">
            {shot.picture_takes.length > 1 && (
              <span aria-label={`${shot.picture_takes.length} 个画面版本`}>
                <Layers size={13} />
                {shot.picture_takes.length}
              </span>
            )}
            {voice && <Mic size={13} aria-label="已有配音" />}
          </span>
        </div>
      </div>
      <div className="shot-actions">
        {commands.map(([action, title, Icon]) => (
          <button
            key={action}
            tabIndex={isSelected ? 0 : -1}
            className="lib-action"
            title={title}
            data-danger={action === "delete" || undefined}
            onClick={(e) => {
              e.stopPropagation();
              onAction(shot.id, action);
            }}
            disabled={action === "up" ? !canMoveUp : action === "down" && !canMoveDown}
          >
            <Icon size={14} />
          </button>
        ))}
      </div>
    </div>
  );
});
