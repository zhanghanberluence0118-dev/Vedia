import { ebml } from "./browserMediaWebm";
import type { PictureTiming } from "./browserRenderTiming";

const { elements, width, uint } = ebml;
type Entry = { id: number; offset: number; start: number; end: number };

// A delayed track can keep a WebM decoder from producing even its first
// picture. Restrict the workaround to finalized, short, single-camera files.
// Replace the audio TrackEntry and its blocks with same-size EBML Void
// elements in a private buffer. Cue positions and all picture bytes survive.
function inspect(view: DataView<ArrayBuffer>, file: Blob): PictureTiming | "more" | undefined {
  const prefix = view.byteLength < file.size;
  let budget = 100_000;
  let video = 0,
    audio = 0,
    tick = 1_000_000,
    duration = 0,
    interval = 0;
  let firstSound: number | undefined;
  const pictures: number[] = [];
  const hide: number[] = [];
  const cues: Entry[] = [];
  let origin: number | undefined;
  function* scan(parent: { start: number; end: number }) {
    for (const entry of elements(view, parent)) {
      if (--budget < 0 || entry.id === 0xbf) throw new Error(); // Leave CRC-protected metadata intact.
      yield entry;
    }
  }
  const integer = (entry: Entry) =>
    entry.end - entry.start <= 8 ? uint(view, entry.start, entry.end) : 0;

  for (const segment of scan({ start: 0, end: view.byteLength })) {
    if (segment.id !== 0x18538067) continue;
    for (const item of scan(segment)) {
      if (item.id === 0x1549a966) {
        for (const info of scan(item)) {
          if (info.id === 0x2ad7b1) tick = integer(info);
          if (info.id === 0x4489) {
            if (info.end - info.start === 4) duration = view.getFloat32(info.start);
            if (info.end - info.start === 8) duration = view.getFloat64(info.start);
          }
        }
      }
      if (item.id === 0x1654ae6b) {
        for (const entry of scan(item)) {
          if (entry.id !== 0xae) continue;
          let kind = 0,
            id = 0,
            step = 0;
          for (const field of scan(entry)) {
            if (field.id === 0xd7) id = integer(field);
            if (field.id === 0x83) kind = integer(field);
            if (field.id === 0x23e383) step = integer(field);
          }
          if (!id) return;
          if (kind === 1 && !video) {
            video = id;
            interval = step / 1e9;
          } else if (kind === 2 && !audio) {
            audio = id;
            hide.push(entry.offset);
          } else return;
        }
      }
      if (item.id === 0x1c53bb6b) {
        for (const point of scan(item))
          if (point.id === 0xbb) {
            for (const field of scan(point)) if (field.id === 0xb3) cues.push(field);
          }
      }
      if (item.id !== 0x1f43b675) continue;
      if (!audio || !video || audio === video || !tick || !duration) return;
      let time = 0;
      for (const row of scan(item)) {
        if (row.id === 0xe7) time = integer(row);
        let block = row.id === 0xa3 ? row : undefined;
        if (row.id === 0xa0) for (const child of scan(row)) if (child.id === 0xa1) block = child;
        if (!block) continue;
        const n = width(view.getUint8(block.start)),
          at = block.start + n;
        if (n > 8 || at + 3 >= block.end) return;
        const track = uint(view, block.start, at, 255 >> n);
        const pts = ((time + view.getInt16(at)) * tick) / 1e9;
        if (track === audio) {
          firstSound ??= pts;
          hide.push(row.offset);
        } else if (track === video) {
          // Laced video has more than one frame per timestamp.
          if (view.getUint8(at + 2) & 6 || pts < 0 || pts <= pictures[pictures.length - 1]) return;
          // WebKit rebases a picture-only track at its first packet.
          // Chromium keeps absolute PTS. Give the private track a zero origin.
          origin ??= time + view.getInt16(at);
          const relative = view.getInt16(at) - origin;
          if (relative < -32768 || relative > 32767) return;
          view.setInt16(at, relative);
          pictures.push(pts);
        } else return;
        if (firstSound !== undefined && pictures.length) {
          // Normal interleaving and codec pre-roll need no private copy.
          if (Math.abs(pictures[0] - firstSound) < 0.1) return;
          if (prefix) return "more";
        }
      }
    }
    break;
  }
  if (prefix) return video && audio && duration ? "more" : undefined;
  const movieSeconds = (duration * tick) / 1e9;
  if (
    !Number.isFinite(movieSeconds) ||
    !(movieSeconds > 0) ||
    !pictures.length ||
    firstSound === undefined
  )
    return;
  const start = pictures[0],
    last = pictures[pictures.length - 1];
  if (last >= movieSeconds || firstSound >= movieSeconds) return;
  const end = interval > 0 ? Math.min(movieSeconds, last + interval) : movieSeconds;
  const anchor = (seconds: number) => {
    let lo = 0,
      hi = pictures.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (pictures[mid] <= seconds) lo = mid;
      else hi = mid;
    }
    return pictures[lo] + Math.min(0.001, ((pictures[lo + 1] ?? end) - pictures[lo]) / 4);
  };
  // Both block times and the random-access index refer to the same
  // first picture. Otherwise engines disagree on the first visible frame.
  for (const cue of cues) {
    let t = Math.max(0, integer(cue) - origin!);
    for (let n = cue.end - 1; n >= cue.start; n--) {
      view.setUint8(n, t);
      t = Math.floor(t / 256);
    }
  }
  for (const offset of hide) view.setUint8(offset, 0xec);
  const source = new Blob([view.buffer], { type: file.type });
  return {
    source,
    start,
    end,
    movieSeconds,
    fps: interval > 0 ? 1 / interval : undefined,
    anchor: (seconds: number) => anchor(seconds) - start,
    originalAnchor: anchor,
  };
}

export async function webmPictureTiming(file: Blob): Promise<PictureTiming> {
  const fallback = { source: file, start: 0 };
  if (file.type !== "video/webm" || file.size > 32 * 1024 * 1024) return fallback;
  try {
    // One small header read for ordinary camera clips. Skip oversized,
    // unfinished, multi-track and unknown layouts without guessing.
    const limit = 128 * 1024;
    if (file.size > limit) {
      const head = inspect(new DataView(await file.slice(0, limit).arrayBuffer()), file);
      if (head !== "more") return fallback;
    }
    const full = inspect(new DataView(await file.arrayBuffer()), file);
    return !full || full === "more" ? fallback : full;
  } catch {
    return fallback;
  }
}
