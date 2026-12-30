import { ChevronLeft, ChevronRight, Film } from "lucide-react";
import { useState } from "react";
import { toPlayableUrl } from "../lib/api";
import { formatTimecode } from "../lib/time";
import type { AssembledShot } from "../types/vedia";
import { LibraryThumbnail } from "./LibraryControls";

export function DeliveryPreview({
  shots,
  from,
  to,
  preferred,
}: {
  shots: AssembledShot[];
  from: number;
  to: number;
  preferred: string | null;
}) {
  const [selected, choose] = useState(preferred);
  const index = Math.max(
    0,
    shots.findIndex((item) => item.shot_id === selected),
  );
  const shot = shots[index];
  const source = shot?.picture_asset;
  const path = source?.kind === "image" ? source.source_path : source?.thumbnail_path;
  return (
    <div className="delivery-preview">
      <div className="delivery-frame">
        <LibraryThumbnail
          url={toPlayableUrl(path)}
          fallback={
            <>
              <Film size={23} aria-hidden />
              <span>{!shot ? "暂无镜头" : !source ? "此镜头将留黑" : "暂无缩略图"}</span>
            </>
          }
        />
      </div>
      <div className="delivery-shots">
        <button
          type="button"
          className="vd-icon"
          aria-label="预览上一镜"
          disabled={index === 0}
          onClick={() => choose(shots[index - 1].shot_id)}
        >
          <ChevronLeft size={16} />
        </button>
        <span className="delivery-shot-name">
          {shot && (
            <>
              <b>{String(index + 1).padStart(2, "0")}</b>
              {shot.title}
            </>
          )}
        </span>
        <span>
          {shot &&
            formatTimecode(
              Math.min(to, shot.timeline_start_us + shot.duration_us) -
                Math.max(from, shot.timeline_start_us),
            )}
        </span>
        <button
          type="button"
          className="vd-icon"
          aria-label="预览下一镜"
          disabled={index + 1 >= shots.length}
          onClick={() => choose(shots[index + 1].shot_id)}
        >
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
