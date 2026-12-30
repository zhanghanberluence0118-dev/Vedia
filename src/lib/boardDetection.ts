import type { BoardGrid } from "./boardFrames";

// Read a narrow strip in each direction. Keep the original resolution along
// the axis being measured so a one-pixel gutter stays one pixel wide.
const samples = 48;
const minSide = 24;
type Axis = {
  size: number;
  opaque: number;
  contrast: Float32Array;
  coverage: Float32Array;
  bars: Map<number, number>;
};
const difference = (data: Uint8ClampedArray, a: number, b: number) =>
  Math.max(
    Math.abs(data[a] - data[b]),
    Math.abs(data[a + 1] - data[b + 1]),
    Math.abs(data[a + 2] - data[b + 2]),
    Math.abs(data[a + 3] - data[b + 3]),
  );

function scan(image: ImageBitmap, vertical: boolean): Axis {
  const size = vertical ? image.height : image.width;
  const strip = document.createElement("canvas");
  const count = Math.min(samples, vertical ? image.width : image.height);
  strip.width = vertical ? count : size;
  strip.height = vertical ? size : count;
  let data: Uint8ClampedArray;
  try {
    const ctx = strip.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw Error();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0, strip.width, strip.height);
    data = ctx.getImageData(0, 0, strip.width, strip.height).data;
  } finally {
    strip.width = strip.height = 0;
  }
  const stride = vertical ? count * 4 : 4;
  const step = vertical ? 4 : size * 4;
  const contrast = new Float32Array(size);
  const coverage = new Float32Array(size);
  const bars = new Map<number, number>();
  let opaque = 0;
  let bar = -1;
  let neutral = 0;
  for (let i = 0; i < size; i++) {
    let solid = true;
    let total = 0;
    let changed = 0;
    let sum = 0;
    let squares = 0;
    const start = i * stride;
    for (let n = 0; n < count; n++) {
      const offset = start + n * step;
      if (data[offset + 3] >= 128) opaque++;
      if (solid && difference(data, offset, start) > 5) solid = false;
      const luminance = (data[offset] + 2 * data[offset + 1] + data[offset + 2]) / 4;
      sum += luminance;
      squares += luminance * luminance;
      if (i === 0) continue;
      const value = difference(data, offset, offset - stride);
      // Cap individual contributions. One bright object in a dark frame
      // cannot provide enough evidence for a cut across an entire row.
      total += Math.min(value, 56);
      if (value > 10) changed++;
    }
    contrast[i] = total / count;
    coverage[i] = changed / count;
    // JPEG chroma subsampling tints neutral separators next to a colourful
    // tile. Their luminance remains nearly constant, even at the edges.
    const mean = sum / count;
    const tone = squares / count - mean * mean < 12 ? (mean < 7 ? -1 : mean > 248 ? 1 : 0) : 0;
    const sameTone = tone !== 0 && tone === neutral;
    if (bar >= 0 && !sameTone && (!(solid || tone) || difference(data, start, bar * stride) > 5)) {
      bars.set(bar, i - bar);
      bar = -1;
    }
    if ((solid || tone) && bar < 0) {
      bar = i;
      neutral = tone;
    }
  }
  if (bar >= 0) bars.set(bar, size - bar);
  return { size, opaque: opaque / (count * size), contrast, coverage, bars };
}

function seam(axis: Axis, at: number) {
  const { contrast, coverage } = axis;
  let peak = at;
  for (const i of [at - 1, at + 1]) if (contrast[i] > contrast[peak]) peak = i;
  // Reject textured areas, soft changes in light and long horizons. A real
  // cut affects many samples on exactly the same line and is much sharper
  // than the local scene. Odd board sizes can straddle the cut.
  let nearby = 0;
  for (let d = 3; d <= 9; d++) nearby += contrast[peak + d] + contrast[peak - d];
  return coverage[peak] >= 0.36 &&
    contrast[peak] >= 12 &&
    contrast[peak] > (nearby / 14) * (coverage[peak] >= 0.55 ? 1.85 : 2.4) + 3
    ? contrast[peak]
    : 0;
}

function divisions(axis: Axis, gap: number, margin: number) {
  const length = axis.size - margin * 2;
  for (let n = Math.min(32, Math.floor(length / minSide)); n >= 2; n--) {
    const available = length - (n - 1) * gap;
    const cell = Math.floor(available / n);
    if (cell < minSide || gap > cell / 2) continue;
    let quality = 0;
    for (let i = 1; i < n; i++) {
      // Match the same remainder distribution used by boardCells().
      const at = margin + i * (cell + gap) + Math.round((i * (available % n)) / (n - 1));
      if (gap) {
        const start = at - gap;
        if (axis.bars.get(start) !== gap || axis.contrast[start] + axis.contrast[at] < 8) break;
        quality += 56;
      } else {
        const strength = seam(axis, at);
        if (!strength) break;
        quality += strength;
      }
      if (i === n - 1) return { count: n, quality: quality / (n - 1) };
    }
  }
  return { count: 1, quality: 0 };
}

// No filenames, metadata, uploads or black-frame removal. Only suggest a
// regular grid whose internal cuts agree. Any failure leaves manual import
// usable, including WebViews that refuse a second canvas readback.
export function detectBoard(image: ImageBitmap): Required<BoardGrid> | undefined {
  if (Math.min(image.width, image.height) < minSide) return;
  try {
    const x = scan(image, false);
    // Sparse transparent graphics (a repeated waveform, for example) can
    // contain perfect periodic edges without containing any picture tiles.
    if (x.opaque < 0.25) return;
    const y = scan(image, true);
    if (y.opaque < 0.25) return;
    const outer = x.bars.get(0);
    const framed =
      outer &&
      [x, y].every((axis) => axis.bars.get(0) === outer && axis.bars.get(axis.size - outer) === outer);
    // A page can have vertical gutters but an unrelated running headline,
    // captions and a footer. Four different margins cannot be represented
    // by the importer's one symmetric margin field. Leave those pages alone.
    if (
      !framed &&
      [x, y].every(
        (axis) =>
          axis.bars.has(0) && [...axis.bars].some(([start, width]) => start + width === axis.size),
      )
    )
      return;
    const margin = framed ? outer : 0;
    const maxGap = Math.max(x.size, y.size) / 6;
    const widths = new Map<number, number>();
    for (const { bars, size } of [x, y]) {
      for (const [start, width] of bars) {
        if (start > 0 && start + width < size && width <= maxGap)
          widths.set(width, (widths.get(width) ?? 0) + 1);
      }
    }
    const candidates = [...widths.keys()].sort((a, b) => widths.get(b)! - widths.get(a)!).slice(0, 12);
    let best: Required<BoardGrid> | undefined;
    let score = 0;
    for (const gap of [...candidates, 0]) {
      const across = divisions(x, gap, margin);
      const down = divisions(y, gap, margin);
      const columns = across.count;
      const rows = down.count;
      const count = rows * columns;
      if (count < 2 || count > 100) continue;
      // With only one dividing line, a centered object is easy to mistake
      // for a second image. Require an unequivocal edge or a solid gutter.
      if (count === 2 && !gap && across.quality + down.quality < 34) continue;
      const rank = (rows + columns - 2) * 100 + across.quality + down.quality;
      if (rank > score) {
        best = { rows, columns, margin, gap };
        score = rank;
      }
    }
    return best;
  } catch {
    return;
  }
}
