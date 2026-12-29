import { mediaSource } from "./browserMediaProbe";

export interface BoardGrid {
  rows: number;
  columns: number;
  gap?: number;
  margin?: number;
}

export interface BoardCell {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Keep preview, export and filename order identical, even when a board's
// dimensions aren't exact multiples of its row and column counts. Remainder
// pixels in the interior are gutters. No resampling, interpolation or bleed.
export function boardCells(width: number, height: number, grid: BoardGrid): BoardCell[] {
  const { rows, columns, gap = 0, margin = 0 } = grid;
  if (
    ![width, height, rows, columns, gap, margin].every(Number.isSafeInteger) ||
    width < 1 ||
    height < 1 ||
    margin < 0 ||
    gap < 0 ||
    rows < 1 ||
    columns < 1 ||
    rows * columns > 100 ||
    Math.max(rows, columns) > 32
  )
    throw Error("请设置 1 至 32 行或列，最多 100 格，间距与边距须为非负整数。");
  const available = (length: number, n: number) => length - 2 * margin - gap * (n - 1);
  const w = Math.floor(available(width, columns) / columns);
  const h = Math.floor(available(height, rows) / rows);
  if (w < 1 || h < 1) throw Error("画格太小，请减少分格数、边距或间距。");
  const start = (index: number, count: number, size: number, length: number) =>
    margin +
    index * (size + gap) +
    (count === 1 ? 0 : Math.round((index * (available(length, count) % count)) / (count - 1)));
  return Array.from({ length: rows * columns }, (_, i) => ({
    x: start(i % columns, columns, w, width),
    y: start(Math.floor(i / columns), rows, h, height),
    width: w,
    height: h,
  }));
}

const maxPixels = 48_000_000;
const maxEdge = 16_384;
export const maxBoardBytes = 200 * 1024 * 1024;

function checkResolution(width: number, height: number) {
  if (width * height > maxPixels || Math.max(width, height) > maxEdge)
    throw Error("分镜图分辨率过高，请选择不超过 4800 万像素、单边不超过 16384 像素的图片。");
  if (!width || !height) throw Error("分镜图尺寸无效，请检查原图格式。");
}

// A tiny compressed file can decode to a huge bitmap. Read only the size
// fields here. The platform decoder is authoritative for rotated JPEGs,
// unusual headers and file validity.
async function preflightSize(image: Blob) {
  const limit = image.type === "image/jpeg" ? 256 * 1024 : 32;
  const bytes = new DataView(await image.slice(0, limit).arrayBuffer());
  const size = bytes.byteLength;
  if (size < 26) return;
  if (image.type === "image/png") checkResolution(bytes.getUint32(16), bytes.getUint32(20));
  else if (image.type === "image/bmp" && bytes.getUint32(14, true) >= 40)
    checkResolution(bytes.getUint32(18, true), Math.abs(bytes.getInt32(22, true)));
  else if (image.type === "image/webp" && size >= 30) {
    const codec = bytes.getUint32(12);
    if (codec === 0x56503858)
      // VP8X
      checkResolution(1 + (bytes.getUint32(23, true) >>> 8), 1 + (bytes.getUint32(26, true) >>> 8));
    else if (codec === 0x56503820)
      // VP8
      checkResolution(bytes.getUint16(26, true) & 0x3fff, bytes.getUint16(28, true) & 0x3fff);
    else if (codec === 0x5650384c) {
      // VP8L
      const packed = bytes.getUint32(21, true);
      checkResolution(1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff));
    }
  } else if (image.type === "image/jpeg") {
    let p = 2;
    while (p + 9 <= size && bytes.getUint8(p) === 0xff) {
      const marker = bytes.getUint8(p + 1);
      if (marker === 0xff) {
        p++;
        continue;
      }
      if (marker === 0xda || marker === 0xd9) break;
      const length = bytes.getUint16(p + 2);
      if (length < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        checkResolution(bytes.getUint16(p + 7), bytes.getUint16(p + 5));
        break;
      }
      p += length + 2;
    }
  }
}

function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("已取消", "AbortError");
}

export async function readBoard(file: File, signal?: AbortSignal): Promise<ImageBitmap> {
  checkAbort(signal);
  const image = await mediaSource(file, "image");
  if (image.size > 96 * 1024 * 1024) throw Error("分镜图过大，请选择不超过 96 MB 的图片。");
  await preflightSize(image);
  checkAbort(signal);
  const bitmap = await createImageBitmap(image).catch(() => {
    throw Error("无法读取分镜图，请检查原图格式。");
  });
  try {
    checkAbort(signal);
    checkResolution(bitmap.width, bitmap.height);
    return bitmap;
  } catch (error) {
    bitmap.close();
    throw error;
  }
}

// PNG compression can block the WebKit UI thread for hundreds of milliseconds
// per tile. Inline the optional worker so the standalone file works offline.
async function batchWorker(pixels: number) {
  if (
    pixels < 1_000_000 ||
    typeof Worker === "undefined" ||
    typeof OffscreenCanvas === "undefined" ||
    typeof OffscreenCanvas.prototype.convertToBlob !== "function"
  )
    return;
  try {
    const { default: Encoder } = await import("./boardEncode.worker?worker&inline");
    return new Encoder();
  } catch {
    // A browser or embedding host may forbid local workers.
    return;
  }
}

function encodeTile(worker: Worker, image: ImageBitmap, cell: BoardCell, signal?: AbortSignal) {
  return new Promise<Blob | null>((resolve) => {
    let active = true;
    const stop = () => finish(null);
    function finish(blob: Blob | null) {
      if (!active) return;
      active = false;
      signal?.removeEventListener("abort", stop);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      resolve(blob);
    }
    worker.onmessage = (e) => finish(e.data instanceof Blob ? e.data : null);
    worker.onerror = (e) => {
      e.preventDefault();
      stop();
    };
    worker.onmessageerror = stop;
    signal?.addEventListener("abort", stop, { once: true });
    const { x, y, width, height } = cell;
    // Never transfer the source. On cancellation the same preview stays live.
    createImageBitmap(image, x, y, width, height).then((tile) => {
      try {
        if (active) worker.postMessage(tile, [tile]);
      } catch {
        stop();
      } finally {
        tile.close();
      }
    }, stop);
  });
}

// The caller owns the bitmap and closes it when the preview is dismissed.
// A single scratch canvas is reused and released on success, error or cancel.
export async function splitBoard(
  image: ImageBitmap,
  grid: BoardGrid,
  options: {
    name?: string;
    // Zero-based source indices. File names retain their original positions.
    selected?: readonly number[];
    signal?: AbortSignal;
    progress?: (done: number, count: number) => void;
  } = {},
): Promise<File[]> {
  const cells = boardCells(image.width, image.height, grid);
  const { name = "分镜", signal, progress } = options;
  const order = options.selected ? [...options.selected] : cells.map((_, i) => i);
  if (
    !order.length ||
    new Set(order).size !== order.length ||
    order.some((i) => !Number.isSafeInteger(i) || !cells[i])
  )
    throw Error("请选择至少一格，且每格只能提取一次。");
  const canvas = document.createElement("canvas");
  let worker: Worker | undefined;
  const results: File[] = [];
  let bytes = 0;
  try {
    checkAbort(signal);
    const { width, height } = cells[0];
    worker = await batchWorker(width * height * order.length);
    let context: CanvasRenderingContext2D | null = null;
    for (const index of order) {
      checkAbort(signal);
      const cell = cells[index];
      let blob = worker ? await encodeTile(worker, image, cell, signal) : null;
      checkAbort(signal);
      if (!blob) {
        // Fall back at the failed tile. Leave completed files and progress alone.
        worker?.terminate();
        worker = undefined;
        if (!context) {
          canvas.width = width;
          canvas.height = height;
          context = canvas.getContext("2d");
          if (!context) throw Error("没有足够空间提取画面，请尝试较小的图片。");
          context.imageSmoothingEnabled = false;
        }
        context.clearRect(0, 0, width, height);
        context.drawImage(image, cell.x, cell.y, width, height, 0, 0, width, height);
        blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      }
      checkAbort(signal);
      if (!blob?.size || blob.type !== "image/png")
        throw Error("提取第 " + (index + 1) + " 格失败，请检查分镜图。");
      bytes += blob.size;
      if (bytes > maxBoardBytes) throw Error("提取的画面超过 200 MB，请减少选中的格子或缩小原图。");
      const label = name + "-" + String(index + 1).padStart(2, "0") + ".png";
      results.push(new File([blob], label, { type: blob.type }));
      progress?.(results.length, order.length);
    }
    checkAbort(signal);
    return results;
  } finally {
    worker?.terminate();
    canvas.width = canvas.height = 0;
  }
}
