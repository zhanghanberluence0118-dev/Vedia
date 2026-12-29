import type { RequiredMedia } from "./browserCameraCoverage";
import { ebml } from "./browserMediaWebm";
import { webmIndex } from "./browserRenderWebm";

type Item = { id: number; offset: number; start: number; end: number; declared?: number };
const { elements, uint } = ebml;

// A finite Segment that runs past the real file end is a positive sign
// of an interrupted copy. A MediaRecorder stream of unknown size is not.
function segment(view: DataView) {
  let budget = 16;
  for (const item of elements(view, { start: 0, end: view.byteLength })) {
    if (--budget < 0) return;
    if (item.id === 0x18538067) return item;
  }
}

function readableHead(view: DataView<ArrayBuffer>, root: Item, need: RequiredMedia) {
  let budget = 100_000;
  function* scan(parent: Item) {
    for (const entry of elements(view, parent)) {
      if (--budget < 0 || entry.id === 0xbf) throw Error(); // CRC-covered data is left untouched.
      yield entry;
    }
  }
  function integer(item: Item) {
    const n = uint(view, item.start, item.end);
    if (item.end - item.start > 8 || !Number.isSafeInteger(n)) throw Error();
    return n;
  }
  function write(at: number, end: number, n: number) {
    if (!Number.isSafeInteger(n) || n < 0) throw Error();
    for (let i = end - 1; i >= at; i--) {
      view.setUint8(i, n);
      n = Math.floor(n / 256);
    }
    if (n) throw Error();
  }
  function resize(item: Item, end: number) {
    // Segment and Cluster both carry four-byte IDs. Preserve the
    // encoded width of their size fields and all data offsets.
    const at = item.offset + 4,
      bits = 7 * (item.start - at);
    const n = end - item.start;
    if (n < 0 || n >= 2 ** bits - 1) throw Error();
    write(at, item.start, n);
    view.setUint8(at, view.getUint8(at) | (128 >> (item.start - at - 1)));
  }

  let cues: Item | undefined, duration: Item | undefined;
  let tick = 1_000_000,
    video = 0,
    audio = 0,
    step = 0,
    delay = 0;
  let last = -1,
    sound = -1,
    end = 0;
  const keys: { at: number; offset: number }[] = [];
  for (const item of scan(root)) {
    if (item.id === 0x114d9b74) {
      for (const entry of scan(item)) {
        if (entry.id !== 0x4dbb) continue;
        let index = false;
        for (const field of scan(entry)) {
          if (field.id === 0x53ab) index = integer(field) === 0x1c53bb6b;
          if (index && field.id === 0x53ac) cues = field;
        }
      }
    }
    if (item.id === 0x1549a966)
      for (const field of scan(item)) {
        if (field.id === 0x2ad7b1) tick = integer(field);
        if (field.id === 0x4489) duration = field;
      }
    if (item.id === 0x1654ae6b)
      for (const track of scan(item)) {
        if (track.id !== 0xae) continue;
        let id = 0,
          type = 0,
          interval = 0,
          padding = 0,
          codec = "";
        for (const field of scan(track)) {
          if (field.id === 0xd7) id = integer(field);
          if (field.id === 0x83) type = integer(field);
          if (field.id === 0x23e383) interval = integer(field);
          if (field.id === 0x56aa) padding = integer(field);
          if (field.id === 0x86 && field.end - field.start < 24)
            codec = String.fromCharCode(
              ...new Uint8Array(view.buffer, field.start, field.end - field.start),
            );
        }
        if (id <= 0 || id >= 127) return;
        if (type === 1 && !video && ["V_VP8", "V_VP9", "V_AV1"].includes(codec)) {
          video = id;
          step = interval;
        } else if (type === 2 && !audio && ["A_OPUS", "A_VORBIS"].includes(codec)) {
          audio = id;
          delay = padding;
        } else return;
      }
    if (item.id !== 0x1f43b675) continue;
    if (!video || !tick || !duration || !cues || video === audio) return;
    let base = 0,
      through = item.start;
    for (const row of scan(item)) {
      if (!row.declared || row.declared > row.end) break;
      if (row.id === 0xe7) base = integer(row);
      let block = row.id === 0xa3 ? row : undefined;
      if (row.id === 0xa0) for (const part of scan(row)) if (part.id === 0xa1) block = part;
      if (block) {
        const i = block.start;
        if (i + 4 >= block.end || !(view.getUint8(i) & 128) || view.getUint8(i + 3) & 6) return;
        const track = view.getUint8(i) & 127,
          stamp = base + view.getInt16(i + 1);
        if (track === video) {
          if (stamp <= last) return;
          if (row.id === 0xa3 && view.getUint8(i + 3) & 128)
            keys.push({ at: stamp, offset: item.offset - root.start });
          last = stamp;
        } else if (track === audio) sound = stamp;
        else return;
      }
      through = row.end;
    }
    if (through > item.start) {
      resize(item, through);
      end = through;
    }
    if (through < item.end) break;
  }
  if (!end || !duration || !cues || !keys.length || keys.length > 4096 || last < 0 || !tick) return;
  // Only complete blocks count. A following audio packet proves the
  // previous interval was recorded, even with variable packet lengths.
  const videoEnd = (last * tick + step) / 1e9;
  const soundEnd = (sound * tick - delay) / 1e9;
  if (
    (need.picture != null && need.picture >= videoEnd) ||
    (need.sound != null && need.sound > soundEnd)
  )
    return;
  const length = (Math.max(videoEnd, soundEnd) * 1e9) / tick;
  if (duration.end - duration.start === 8) view.setFloat64(duration.start, length);
  else if (duration.end - duration.start === 4) view.setFloat32(duration.start, length);
  else return;
  const index = webmIndex(keys, 0, video);
  write(cues.start, cues.end, end - root.start);
  resize(root, end + index.length);
  return new Blob([new Uint8Array(view.buffer, 0, end), index], { type: "video/webm" });
}

/** Only the decoder sees this temporary seek index. All original blocks,
 * the archive, the media bin and recovery snapshots keep the source bytes. */
export async function webmCoverage(file: Blob, need: RequiredMedia) {
  const head = segment(new DataView(await file.slice(0, 4096).arrayBuffer()));
  if (!head?.declared || head.declared <= file.size) return "intact";
  if (file.size > 32 * 1024 * 1024) return "missing";
  try {
    const view = new DataView(await file.arrayBuffer());
    const root = segment(view);
    return (root && readableHead(view, root, need)) || "missing";
  } catch {
    return "missing";
  }
}
