import { Plus, Trash2, Volume2, VolumeX } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { musicDuration, ramps, type Ramps } from "../lib/audio";
import { episodeLength } from "../lib/transport";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, AssembledShot, BgmClip } from "../types/vedia";
import { MusicTiming } from "./MusicTiming";
import { LEAD, type TimelineView } from "./useTimelineView";

export function Wave({
  asset,
  start,
  duration,
  fade,
}: {
  asset?: Asset | null;
  start: number;
  duration: number;
  fade?: Ramps;
}) {
  const url = toPlayableUrl(asset?.thumbnail_path);
  if (!url || !asset || duration <= 0) return null;
  const { head, tail } = ramps(fade ?? {}, duration);
  const a = (100 * head) / duration + "%";
  const b = 100 - (100 * tail) / duration + "%";
  return (
    <span
      className="vtl-wave"
      style={{
        clipPath:
          head || tail
            ? "polygon(0 50%, " + a + " 0, " + b + " 0, 100% 50%, " + b + " 100%, " + a + " 100%)"
            : undefined,
      }}
    >
      <img
        alt=""
        loading="lazy"
        src={url}
        draggable={false}
        style={{
          left: (-100 * start) / duration + "%",
          width: (100 * asset.duration_us) / duration + "%",
        }}
      />
    </span>
  );
}

export function TimelineMusic({
  shots,
  view,
  musicId,
  tracks,
  addMusic,
  choose,
}: {
  shots: AssembledShot[];
  view: TimelineView;
  musicId: string;
  tracks: BgmClip[];
  addMusic: () => void;
  choose: (id: string) => void;
}) {
  const { updateBgm, deleteBgm, project } = useWorkbenchStore.getState();
  const total = episodeLength(shots);
  const music = tracks.find((t) => t.id === musicId) ?? tracks[0];
  const asset = project.assets.find((a) => a.id === music?.asset_id);
  const duration = music ? musicDuration(music, total) : 0;
  return (
    <div className="vtl-lane vtl-music">
      {music ? (
        <>
          {duration > 0 && (
            <div
              className="vtl-music-clip"
              data-muted={music.muted || undefined}
              style={{ left: LEAD + view.px(music.timeline_start_us), width: view.px(duration) }}
            >
              <Wave asset={asset} start={music.trim_in_us} duration={duration} fade={music} />
            </div>
          )}
          <div className="vtl-music-tools">
            <select
              aria-label="选择要调节的配乐"
              title={music.label}
              value={music.id}
              onChange={(e) => choose(e.target.value)}
            >
              {tracks.map((clip) => (
                <option key={clip.id} value={clip.id}>
                  {clip.label}
                </option>
              ))}
            </select>
            <button
              className="vd-icon"
              title="静音/取消静音"
              aria-pressed={music.muted}
              onClick={() => updateBgm(music.id, { muted: !music.muted })}
            >
              {music.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <input
              type="range"
              aria-label="配乐音量"
              aria-valuetext={Math.round(music.volume * 100) + "%"}
              min="0"
              max="2"
              step="0.01"
              value={music.volume}
              onChange={(e) => updateBgm(music.id, { volume: e.target.valueAsNumber })}
            />
            <button
              className="vtl-volume"
              title="恢复配乐音量至 100%"
              onClick={() => {
                if (music.volume !== 1) updateBgm(music.id, { volume: 1 });
              }}
            >
              {Math.round(music.volume * 100)}%
            </button>
            {asset && (
              <MusicTiming key={music.id} clip={music} asset={asset} total={total} shots={shots} />
            )}
            <button className="vd-icon" title="删除配乐" onClick={() => deleteBgm(music.id)}>
              <Trash2 size={15} />
            </button>
          </div>
        </>
      ) : (
        <button className="vtl-add" onClick={addMusic}>
          <Plus size={14} />
          添加配乐
        </button>
      )}
    </div>
  );
}
