import { resolveSafeFrameMode, safeFrameGuides } from "../lib/safeFrame";

export function SafeFrameOverlay({ aspect }: { aspect: string }) {
  const mode = resolveSafeFrameMode(aspect);
  return (
    <div className="viewer-safe" aria-label="安全框" data-safe={mode}>
      {safeFrameGuides(mode).map((guide) => (
        <div
          key={guide.id}
          className={guide.band ? "viewer-safe-band" : "viewer-safe-inset"}
          title={guide.label}
          style={
            guide.inset
              ? {
                  top: guide.inset.top + "%",
                  right: guide.inset.right + "%",
                  bottom: guide.inset.bottom + "%",
                  left: guide.inset.left + "%",
                }
              : {
                  top: guide.band?.top != null ? guide.band.top + "%" : undefined,
                  right: guide.band?.right != null ? guide.band.right + "%" : undefined,
                  bottom: guide.band?.bottom != null ? guide.band.bottom + "%" : undefined,
                  left: guide.band?.left != null ? guide.band.left + "%" : undefined,
                  width: guide.band?.width != null ? guide.band.width + "%" : undefined,
                  height: guide.band?.height != null ? guide.band.height + "%" : undefined,
                }
          }
        />
      ))}
    </div>
  );
}
