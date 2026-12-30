// Some WebKit decoders report the length of just the initial buffer for
// unfinished WebM/Matroska files. They then clamp seeks to that false end.
// Check for a later block timestamp before committing a destructive short
// trim. The original file remains byte-for-byte intact.
type Range = { start: number; end: number };
const width = (first: number) => Math.clz32(first) - 23;

function uint(view: DataView, start: number, end: number, mask = 255) {
  let value = view.getUint8(start) & mask;
  for (let i = start + 1; i < end; i++) value = value * 256 + view.getUint8(i);
  return value;
}

// EBML element IDs include the leading length marker. Sizes exclude it, and
// a size with every value bit set extends to the end of the enclosing range.
function* elements(view: DataView, range: Range) {
  let i = range.start;
  while (i < range.end) {
    const offset = i;
    const idBytes = width(view.getUint8(i));
    if (idBytes > 4 || i + idBytes >= range.end) return;
    const id = uint(view, i, i + idBytes);
    i += idBytes;
    const sizeBytes = width(view.getUint8(i));
    const start = i + sizeBytes;
    if (sizeBytes > 8 || start > range.end) return;
    const size = uint(view, i, start, 255 >> sizeBytes);
    const declared = size === 2 ** (7 * sizeBytes) - 1 ? undefined : start + size;
    const end = Math.min(range.end, declared ?? range.end);
    if (end > start) yield { id, offset, start, end, declared };
    i = end;
  }
}

function verify(view: DataView, seconds: number) {
  let unit = 1_000_000; // Default nanoseconds per timestamp tick.
  for (const segment of elements(view, { start: 0, end: view.byteLength })) {
    if (segment.id !== 0x18538067) continue;
    for (const item of elements(view, segment)) {
      if (item.id === 0x1549a966) {
        // Segment Info
        for (const field of elements(view, item)) {
          if (field.id === 0x4489) return true; // Finalized files declare Duration.
          if (field.id === 0x2ad7b1 && field.end - field.start <= 8)
            unit = uint(view, field.start, field.end);
        }
      }
      if (item.id !== 0x1f43b675) continue; // Cluster
      let time = 0;
      for (const block of elements(view, item)) {
        if (block.id === 0xe7 && block.end - block.start <= 8)
          time = uint(view, block.start, block.end);
        if (block.id !== 0xa3) continue; // SimpleBlock: track number, signed relative time, flags.
        const trackBytes = width(view.getUint8(block.start));
        const offset = block.start + trackBytes;
        if (trackBytes > 8 || offset + 3 > block.end) continue;
        const timestamp = (time + view.getInt16(offset)) * unit;
        if (timestamp > (seconds + 0.1) * 1e9)
          throw new Error("浏览器只识别了视频开头的时长，请换用完整封装的视频或在桌面版导入。");
      }
    }
  }
  return false;
}

export async function verifyWebmDuration(file: Blob, seconds: number) {
  // The first read normally finds Duration. Bound extra work on incomplete
  // streams, skipping compressed payloads without decoding the whole movie.
  for (const limit of [4096, 1024 * 1024]) {
    const view = new DataView(await file.slice(0, limit).arrayBuffer());
    if (verify(view, seconds) || file.size <= limit) return;
  }
}

// Reuse the same bounded element reader when an offline mix needs the
// first audio block's source time, without opening a second video decoder.
export const ebml = { elements, width, uint };
