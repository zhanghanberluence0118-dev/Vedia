import { resolveSafeFrameMode, safeFrameGuides } from "../lib/safeFrame";

export function SafeFrameOverlay({
  enabled,
  mode,
  aspect,
}: {
  enabled: boolean;
  mode?: string;
  aspect: string;
}) {
  if (!enabled) return null;
  const resolved = resolveSafeFrameMode(mode, aspect);
  const guides = safeFrameGuides(resolved);
  return (
    <div
      data-testid="safe-frame-overlay"
      data-mode={resolved}
      className="absolute inset-0 pointer-events-none z-20"
    >
      {guides.map((guide) => {
        if (guide.inset) {
          const { top, right, bottom, left } = guide.inset;
          return (
            <div
              key={guide.id}
              data-guide={guide.id}
              className="absolute border border-dashed border-amber-300/80"
              style={{
                top: `${top}%`,
                right: `${right}%`,
                bottom: `${bottom}%`,
                left: `${left}%`,
              }}
            >
              <span className="absolute -top-4 left-0 text-[9px] text-amber-200/90">{guide.label}</span>
            </div>
          );
        }
        const band = guide.band!;
        return (
          <div
            key={guide.id}
            data-guide={guide.id}
            className={`absolute ${guide.id === "social" ? "bg-rose-500/15 border-l border-rose-300/70" : "bg-sky-400/15 border-t border-sky-200/70"}`}
            style={{
              top: band.top != null ? `${band.top}%` : undefined,
              right: band.right != null ? `${band.right}%` : undefined,
              bottom: band.bottom != null ? `${band.bottom}%` : undefined,
              left: band.left != null ? `${band.left}%` : undefined,
              height: band.height != null ? `${band.height}%` : undefined,
              width: band.width != null ? `${band.width}%` : undefined,
            }}
          >
            <span className="absolute top-1 left-1 text-[9px] text-white/80">{guide.label}</span>
          </div>
        );
      })}
    </div>
  );
}
