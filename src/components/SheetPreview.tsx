import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { SheetImage } from "../lib/contactSheetImage";
import type { SheetPlan } from "../lib/contactSheet";
import { usePanelSize } from "./LibraryControls";

export function SheetPreview({
  image,
  url,
  plan,
  description,
}: {
  image: SheetImage;
  url: string;
  plan: SheetPlan;
  description: string;
}) {
  const area = useRef<HTMLButtonElement>(null);
  const { width, height } = usePanelSize(area);
  const [selected, focus] = useState<number>();
  const swipe = useRef<number>();
  const swiped = useRef(false);
  const { columns, cellWidth, cellHeight } = plan.grid;
  const boxes =
    image.boxes ??
    plan.cells.map((_, i) => ({
      x: (i % columns) * cellWidth,
      y: Math.floor(i / columns) * cellHeight,
      width: cellWidth,
      height: cellHeight,
    }));
  const last = boxes.length - 1;
  const index = selected ?? 0;
  const box =
    selected === undefined ? { x: 0, y: 0, width: image.width, height: image.height } : boxes[index];
  const cell = plan.cells[index];
  const title = "第 " + cell.number + " 镜 · " + (cell.shot.title.trim() || "未命名镜头");
  const fit =
    Math.min(width / box.width, height / box.height) *
    (selected !== undefined && image.boxes ? 0.94 : 1);
  const label = selected === undefined ? "放大分镜图" : "缩回分镜图";
  const alt =
    selected === undefined ? "分镜图预览 · " + description : title + " " + cell.shot.dialogue_text;
  const next = (i: number) => focus(Math.min(last, Math.max(0, i)));

  // Hit-test in PNG coordinates, including the letterboxing, header and
  // gutters. An empty tile at the end of a page never opens a different shot.
  function inspect(clientX: number, clientY: number) {
    const { left, top } = area.current!.getBoundingClientRect();
    const x = (clientX - left - width / 2) / fit + image.width / 2;
    const y = (clientY - top - height / 2) / fit + image.height / 2;
    const i = boxes.findIndex((b) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height);
    if (i >= 0) {
      area.current?.focus({ preventScroll: true });
      focus(i);
    }
  }

  if (!last) return <img className="sheet-single" src={url} alt={alt} draggable={false} />;
  return (
    <div
      className="sheet-view"
      onKeyDown={(e) => {
        if (selected === undefined || e.ctrlKey || e.altKey || e.metaKey) return;
        switch (e.key) {
          case "Escape":
            focus(undefined);
            area.current?.focus();
            break;
          case "ArrowRight":
            next(selected + 1);
            break;
          case "ArrowLeft":
            next(selected - 1);
            break;
          case "Home":
            focus(0);
            break;
          case "End":
            focus(last);
            break;
          default:
            return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button
        ref={area}
        type="button"
        className="sheet-inspect"
        aria-label={label}
        title={label}
        aria-expanded={selected !== undefined}
        onClick={(event) => {
          if (swiped.current && event.detail) return;
          if (selected !== undefined) focus(undefined);
          else if (!event.detail) focus(0);
          else inspect(event.clientX, event.clientY);
        }}
        onPointerDown={(event) => {
          swiped.current = false;
          if (selected === undefined || event.button !== 0) return;
          swipe.current = event.clientX;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerUp={(event) => {
          if (swipe.current === undefined) return;
          const distance = event.clientX - swipe.current;
          swipe.current = undefined;
          if (Math.abs(distance) < 32) return;
          swiped.current = true;
          next(index - Math.sign(distance));
        }}
        onLostPointerCapture={() => {
          swipe.current = undefined;
        }}
      >
        <span style={{ width: box.width * fit, height: box.height * fit }}>
          <img
            src={url}
            alt={alt}
            draggable={false}
            style={{
              width: image.width * fit,
              height: image.height * fit,
              left: -box.x * fit,
              top: -box.y * fit,
            }}
          />
        </span>
      </button>
      {selected !== undefined && (
        <div className="sheet-inspect-step" role="group" aria-label="逐镜检查">
          <button
            className="vd-icon"
            aria-label="查看上一镜"
            disabled={index === 0}
            onClick={() => next(index - 1)}
          >
            <ChevronLeft aria-hidden size={16} />
          </button>
          <span role="status" aria-label={title}>
            {image.boxes ? index + 1 + " / " + boxes.length : title}
          </span>
          <button
            className="vd-icon"
            aria-label="查看下一镜"
            disabled={index === last}
            onClick={() => next(index + 1)}
          >
            <ChevronRight aria-hidden size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
