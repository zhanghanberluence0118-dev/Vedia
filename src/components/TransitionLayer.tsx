import { useMemo } from "react";
import { usePreviewMedia } from "../lib/preview";
import { assembleEpisode, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import { cutTransitions, transitionAt } from "../lib/transitions";
import { videoPosition } from "../lib/monitor";
import { frameUs } from "../lib/time";
import type { AssembledShot } from "../types/vedia";

export function TransitionLayer({ shot }: { shot: AssembledShot | null }) {
  const project = useStore((s) => s.project);
  const time = useStore((s) => s.playheadUs);
  const shots = useMemo(() => assembleEpisode(project), [project]);
  const blend = transitionAt(cutTransitions(shots), time);
  const neighbor = blend
    ? shots[time < blend.cut.cutUs ? blend.cut.to : blend.cut.from]
    : null;
  const preview = usePreviewMedia(neighbor?.picture_asset ?? null);
  if (!shot || !blend) return null;
  if (blend.black > 0) {
    return <div className="viewer-transition-black" style={{ opacity: blend.black }} />;
  }
  const weight = time < blend.cut.cutUs ? blend.incoming : blend.outgoing;
  if (!neighbor || weight <= 0) return null;
  const frame = frameUs(project.settings.fps);
  const src = preview.url;
  return (
    <div className="viewer-transition-layer" style={{ opacity: weight }} aria-hidden="true">
      {neighbor.picture_asset?.kind === "image" && src ? (
        <img src={src} alt="" draggable={false} />
      ) : src && neighbor.picture_asset?.kind === "video" ? (
        <video
          src={src}
          muted
          playsInline
          ref={(el) => {
            if (!el) return;
            const target = videoPosition(neighbor, time, frame);
            if (Math.abs(el.currentTime - target) > 0.04) el.currentTime = target;
          }}
        />
      ) : (
        <div className="viewer-transition-black" />
      )}
    </div>
  );
}
