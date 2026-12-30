import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Minus, Plus, X } from "lucide-react";
import type { BoardCell } from "../lib/boardFrames";
import { usePanelSize } from "./LibraryControls";

export type BoardOrder = "rows" | "reverse" | "columns";

export function orderedCells(count: number, columns: number, order: BoardOrder) {
  const cells = Array.from({ length: count }, (_, i) => i);
  if (order === "reverse") return cells.map((i) => i + columns - 1 - 2 * (i % columns));
  if (order === "columns")
    return cells.map((i) => Math.floor(i / (count / columns)) + (i % (count / columns)) * columns);
  return cells;
}

interface PreviewProps {
  whole?: boolean;
  image: ImageBitmap;
  cells: BoardCell[];
  columns: number;
  order: BoardOrder;
  setOrder: (order: BoardOrder) => void;
  selected: number[];
  change: (skipped: Set<number>) => void;
  disabled: boolean;
}

export function BoardPreview({
  whole = false,
  image,
  cells,
  columns,
  order,
  setOrder,
  selected,
  change,
  disabled,
}: PreviewProps) {
  const surface = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const [cursor, setCursor] = useState(0);
  // Zoom around the centre of the area the editor is looking at. Moving the
  // scrollbars first lets them inspect a gutter without losing its location.
  const anchor = useRef<[number, number]>();
  function resize(factor: number) {
    const el = surface.current;
    if (el)
      anchor.current = [
        (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
        (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
      ];
    setZoom(factor);
  }
  useLayoutEffect(() => {
    const el = surface.current;
    if (!el || !anchor.current) return;
    const [x, y] = anchor.current;
    el.scrollLeft = x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = y * el.scrollHeight - el.clientHeight / 2;
    anchor.current = undefined;
  }, [zoom]);
  const { width, height } = usePanelSize(surface);
  const scale = Math.min(width / image.width, height / image.height) * zoom || 1;
  const shownWidth = image.width * scale,
    shownHeight = image.height * scale;
  const pixelScale = Math.min(
    1,
    3072 / Math.max(image.width, image.height),
    scale * window.devicePixelRatio,
  );
  const indices = new Map(selected.map((id, i) => [id, i + 1]));
  const skipped = cells.map((_, i) => i).filter((i) => !indices.has(i));
  const focusIndex = cursor >= cells.length ? 0 : cursor;
  useLayoutEffect(() => {
    // Loading disables the previous button. Restore keyboard navigation if
    // the browser dropped focus, without pulling it from a form field.
    if (!disabled && document.activeElement === document.body)
      surface.current
        ?.querySelector<HTMLButtonElement>('button[tabindex="0"]')
        ?.focus({ preventScroll: true });
  }, [disabled, image]);
  useLayoutEffect(() => {
    const el = canvas.current!;
    el.width = Math.max(1, Math.round(image.width * pixelScale));
    el.height = Math.max(1, Math.round(image.height * pixelScale));
    const ctx = el.getContext("2d");
    if (ctx) {
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, 0, 0, el.width, el.height);
    }
    return () => {
      el.width = el.height = 0;
    };
  }, [image, pixelScale]);
  function moveCursor(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const i = {
      ArrowLeft: index % columns ? index - 1 : index,
      ArrowRight: index % columns < columns - 1 ? index + 1 : index,
      ArrowUp: index - columns,
      ArrowDown: index + columns,
      Home: 0,
      End: cells.length - 1,
    }[event.key];
    if (i === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    const target = surface.current?.querySelectorAll<HTMLButtonElement>("button")[i];
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  function toggle(i: number) {
    const next = new Set(skipped);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    change(next);
  }
  const tiny = cells.length && (cells[0].width * scale < 50 || cells[0].height * scale < 32);
  return (
    <div className="board-media" data-whole={whole || undefined}>
      <div className="board-view-controls">
        {whole ? (
          <div>原图</div>
        ) : (
          <div className="board-order">
            <select
              aria-label="阅读顺序"
              disabled={disabled}
              value={order}
              onChange={(e) => setOrder(e.target.value as BoardOrder)}
            >
              <option value="rows">从左到右</option>
              <option value="reverse">从右到左</option>
              <option value="columns">逐列向下</option>
            </select>
            <ChevronDown size={13} aria-hidden />
          </div>
        )}
        <span />
        <button
          className="vd-icon"
          title="缩小分镜图"
          disabled={zoom === 1}
          onClick={() => resize(zoom / 2)}
        >
          <Minus size={14} aria-hidden />
        </button>
        <button className="board-fit" aria-label="适合窗口" title="适合窗口" onClick={() => resize(1)}>
          {Math.round(scale * 100)}%
        </button>
        <button
          className="vd-icon"
          title="放大分镜图"
          disabled={zoom >= 8}
          onClick={() => resize(zoom * 2)}
        >
          <Plus size={14} aria-hidden />
        </button>
      </div>
      <div className="board-viewport" ref={surface}>
        <div className="board-contact" style={{ width: shownWidth, height: shownHeight }}>
          <canvas
            ref={canvas}
            aria-hidden={!whole}
            role={whole ? "img" : undefined}
            aria-label={whole ? "粘贴画面预览" : undefined}
          />
          {!whole && (
            <>
              <svg
                aria-hidden
                className="board-gutters"
                viewBox={"0 0 " + image.width + " " + image.height}
                preserveAspectRatio="none"
              >
                <path
                  fillRule="evenodd"
                  d={
                    "M0 0H" +
                    image.width +
                    "V" +
                    image.height +
                    "H0Z" +
                    cells
                      .map(
                        (c) =>
                          "M" + c.x + " " + c.y + "h" + c.width + "v" + c.height + "h-" + c.width + "Z",
                      )
                      .join("")
                  }
                />
              </svg>
              <div role="group" aria-label="点按画格切换选取，方向键移动，空格切换">
                {cells.map((c, i) => {
                  const n = indices.get(i);
                  const title = "第 " + (i + 1) + " 格";
                  return (
                    <button
                      key={i}
                      disabled={disabled}
                      aria-pressed={!!n}
                      aria-label={title}
                      title={title + " · " + (n ? "第 " + n + " 个导入" : "已跳过")}
                      tabIndex={i === focusIndex ? 0 : -1}
                      onFocus={() => setCursor(i)}
                      onKeyDown={(e) => moveCursor(e, i)}
                      onClick={() => toggle(i)}
                      style={{
                        left: c.x * scale,
                        top: c.y * scale,
                        width: c.width * scale,
                        height: c.height * scale,
                      }}
                    >
                      {!tiny && <span>{n || <X size={12} aria-hidden />}</span>}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
      {!whole && (
        <div className="board-preview-foot">
          <span>
            {selected.length} / {cells.length} 格
          </span>
          <span>点按画格可跳过</span>
          <button
            className="vd-button is-quiet"
            disabled={!skipped.length || disabled}
            onClick={() => change(new Set())}
          >
            <Check size={13} aria-hidden />
            全选
          </button>
          <button
            className="vd-button is-quiet"
            disabled={!cells.length || disabled}
            onClick={() => change(new Set(selected))}
          >
            反选
          </button>
        </div>
      )}
    </div>
  );
}
