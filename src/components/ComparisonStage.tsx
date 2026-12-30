import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronsLeftRight } from "lucide-react";
import { SourceMedia, type useSourceMedia } from "./SourceMedia";
import { usePanelSize } from "./LibraryControls";
import type { Asset } from "../types/vedia";

type Clip = ReturnType<typeof useSourceMedia>;
export type Solo = "a" | "b";
type Point = { x: number; y: number };
const center = { x: 0.5, y: 0.5 };

// Keep a focal point in image coordinates. Two different aspect ratios can
// share it, with a separate clamp on each side to avoid empty pan regions.
function geometry(asset: Asset, width: number, height: number, scale: number, focus: Point) {
  const ratio = asset.width && asset.height ? asset.width / asset.height : width / height;
  const axis = (size: number, viewport: number, target: number) => {
    const pixels = size * scale;
    const limit = Math.max(0, (pixels - viewport) / 2);
    const shift = Math.max(-limit, Math.min(limit, (0.5 - target) * pixels));
    const drag = (distance: number) =>
      limit ? 0.5 - Math.max(-limit, Math.min(limit, shift + distance)) / pixels : target;
    return { shift, drag };
  };
  const x = axis(Math.min(width, height * ratio), width, focus.x);
  const y = axis(Math.min(height, width / ratio), height, focus.y);
  return {
    style: {
      "--inspect-transform": "translate(" + x.shift + "px," + y.shift + "px) scale(" + scale + ")",
    } as CSSProperties,
    pan: (dx: number, dy: number) => ({ x: x.drag(dx), y: y.drag(dy) }),
  };
}

interface Props {
  left: Clip;
  right: Clip;
  pair: boolean;
  solo?: Solo;
  scale: number;
  reset: () => void;
}

export function ComparisonStage({ left, right, pair, solo, scale, reset }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const [split, wipe] = useState(50);
  const [focus, move] = useState(center);
  const { width, height } = usePanelSize(stage);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    start: Point;
    pan: (x: number, y: number) => Point;
  }>();
  const magnified = scale > 1;
  const w = Math.max(1, pair ? (width - 1) / 2 : width);
  const h = Math.max(1, height);
  const a = geometry(left.asset, w, h, scale, focus);
  const b = geometry(right.asset, w, h, scale, focus);
  useLayoutEffect(() => {
    drag.current = undefined;
    if (!magnified) move(center);
  }, [scale, pair, solo, width, height, left.asset, right.asset]);
  return (
    <div
      ref={stage}
      className="compare-stage"
      role="group"
      aria-label="对照画面"
      aria-description={magnified ? "拖动或按方向键同步移动两幅画面，按 0 键复位" : undefined}
      tabIndex={magnified ? 0 : undefined}
      data-pair={pair || undefined}
      data-solo={solo}
      data-scale={scale}
      onKeyDown={(e) => {
        if (!magnified || e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
        const step = e.shiftKey ? 96 : 24;
        const target = solo === "b" ? b : a;
        switch (e.key) {
          case "ArrowLeft":
            move(target.pan(step, 0));
            break;
          case "ArrowRight":
            move(target.pan(-step, 0));
            break;
          case "ArrowUp":
            move(target.pan(0, step));
            break;
          case "ArrowDown":
            move(target.pan(0, -step));
            break;
          default:
            return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={(e) => {
        if (magnified && !(e.target instanceof HTMLInputElement)) reset();
      }}
      onPointerDown={(e) => {
        if (!magnified || e.button !== 0 || !e.isPrimary || e.target instanceof HTMLInputElement)
          return;
        const side = (e.target as Element).closest<HTMLElement>("[data-side]")?.dataset.side;
        drag.current = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          start: focus,
          pan: (side === "b" ? b : a).pan,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const at = drag.current;
        if (at?.id === e.pointerId) move(at.pan(e.clientX - at.x, e.clientY - at.y));
      }}
      onPointerCancel={(e) => {
        if (drag.current?.id === e.pointerId) move(drag.current.start);
        drag.current = undefined;
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
    >
      <div className="compare-layer" data-side="a" aria-hidden={solo === "b"} style={a.style}>
        <SourceMedia clip={left} />
      </div>
      <div
        className="compare-layer"
        data-side="b"
        aria-hidden={solo === "a"}
        style={{ ...b.style, clipPath: pair || solo ? undefined : "inset(0 0 0 " + split + "%)" }}
      >
        <SourceMedia clip={right} />
      </div>
      {!pair && !solo && (
        <>
          <div className="compare-divider" style={{ left: split + "%" }}>
            <ChevronsLeftRight size={23} aria-hidden />
          </div>
          <input
            type="range"
            aria-label="分屏位置"
            title="拖动分屏线 · 双击居中"
            className="compare-wipe"
            min={0}
            max={100}
            value={split}
            style={
              magnified
                ? {
                    clipPath:
                      "inset(0 calc(" + (100 - split) + "% - 18px) 0 calc(" + split + "% - 18px))",
                  }
                : undefined
            }
            onDoubleClick={() => wipe(50)}
            onChange={(e) => wipe(+e.target.value)}
          />
        </>
      )}
    </div>
  );
}
