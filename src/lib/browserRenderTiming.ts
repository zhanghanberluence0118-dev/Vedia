/** A held frame must stay visible through the whole PTS interval. Some
 * HTML video backends instead seek to the next frame in a sparse MP4.
 * Read only an ordinary movie's timing metadata, never its sample payload.
 * Leave constant-rate, fragmented and nonstandard edits to the native seek. */
type View = DataView<ArrayBuffer>;
export type FrameAnchor = (seconds: number) => number;

export function box(view: View, at = 0, limit = view.byteLength) {
  if (at + 8 > view.byteLength) return;
  const size = view.getUint32(at);
  const start = at + (size === 1 ? 16 : 8);
  if (start > view.byteLength) return;
  const length = size === 1 ? Number(view.getBigUint64(at + 8)) : size;
  const end = size ? at + length : limit;
  if (end < start || end > limit) return;
  const type = String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + at + 4, 4));
  return { type, start, end };
}

export function children(view: View | undefined, type: string) {
  const found: View[] = [];
  if (!view) return found;
  let at = 0;
  for (let i = 0; at < view.byteLength && i < 256; i++) {
    const child = box(view, at);
    if (!child) break;
    if (child.type === type)
      found.push(new DataView(view.buffer, view.byteOffset + child.start, child.end - child.start));
    at = child.end;
  }
  return found;
}

function timing(movie: View): FrameAnchor | undefined {
  if (children(movie, "mvex").length) return;
  for (const track of children(movie, "trak")) {
    const media = children(track, "mdia")[0];
    if (children(media, "hdlr")[0]?.getUint32(8) !== 0x76696465) continue; // vide
    const table = children(children(media, "minf")[0], "stbl")[0];
    const durations = children(table, "stts")[0];
    const rows = durations?.getUint32(4);
    if (!durations || rows < 2 || rows * 8 + 8 !== durations.byteLength) return;
    const header = children(media, "mdhd")[0];
    const scale = header?.getUint32(header.getUint8(0) === 1 ? 20 : 12);
    if (!scale) return;

    let count = 0;
    for (let i = 8; i < durations.byteLength; i += 8) count += durations.getUint32(i);
    if (count < 2 || count > 120_000) return;
    const pts = new Float64Array(count);
    let time = 0;
    for (let i = 8, j = 0; i < durations.byteLength; i += 8) {
      const delta = durations.getUint32(i + 4);
      if (!delta) return;
      for (let left = durations.getUint32(i); left; left--) {
        pts[j++] = time;
        time += delta;
      }
    }
    // Composition offsets put B-frames back into presentation order.
    const offsets = children(table, "ctts")[0];
    if (offsets) {
      if (offsets.getUint32(4) * 8 + 8 !== offsets.byteLength) return;
      let j = 0;
      for (let i = 8; i < offsets.byteLength; i += 8) {
        const end = j + offsets.getUint32(i);
        if (end > count) return;
        const skip = offsets.getUint8(0) === 1 ? offsets.getInt32(i + 4) : offsets.getUint32(i + 4);
        while (j < end) pts[j++] += skip;
      }
      if (j !== count) return;
      pts.sort();
    }
    const edit = children(children(track, "edts")[0], "elst")[0];
    if (edit) {
      const long = edit.getUint8(0) === 1;
      const start = long ? Number(edit.getBigInt64(16)) : edit.getInt32(12);
      if (edit.getUint32(4) !== 1 || start !== pts[0] || edit.getUint32(long ? 24 : 16) !== 65536)
        return;
    } else if (pts[0] !== 0) return;

    // A shortened last packet or tick rounding does not make a CFR movie variable.
    const step = pts[1] - pts[0];
    if (!pts.some((t, i) => i > 1 && Math.abs(t - pts[i - 1] - step) > 1)) return;
    return (seconds) => {
      const at = seconds * scale + pts[0];
      let lo = 0,
        hi = count;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (pts[mid] <= at) lo = mid;
        else hi = mid;
      }
      // Just inside this frame, clear of the exact timestamp boundary.
      return Math.min(seconds, (pts[lo] - pts[0]) / scale + 0.001);
    };
  }
}

async function movieHeader(file: Blob) {
  if (file.type !== "video/mp4" && file.type !== "video/quicktime") return;
  let at = 0;
  for (let i = 0; i < 16 && at + 8 <= file.size; i++) {
    const bytes = await file.slice(at, at + 16).arrayBuffer();
    const b = box(new DataView(bytes), 0, file.size - at);
    if (!b) return;
    if (b.type === "moov") {
      if (b.end > 2 * 1024 * 1024) return;
      const movie = await file.slice(at + b.start, at + b.end).arrayBuffer();
      return { movie: new DataView(movie), offset: at + b.start };
    }
    at += b.end;
  }
}

export async function frameAnchor(file: Blob): Promise<FrameAnchor | undefined> {
  const header = await movieHeader(file);
  try {
    return header && timing(header.movie);
  } catch {
    return;
  }
}

/** Some WebKit demuxers never reach loadedmetadata when camera sound
 * and picture have different starting edits. For stills only, hide audio
 * tracks in a private copy of the small movie header. All video timestamps,
 * byte offsets, edit lists and the original media payload stay intact. */
export async function pictureSource(file: Blob): Promise<Blob> {
  try {
    const header = await movieHeader(file);
    if (!header || children(header.movie, "mvex").length) return file;
    const { movie, offset } = header;
    let delayed = false,
      pictures = 0;
    const audio: number[] = [];
    let at = 0;
    for (let i = 0; at < movie.byteLength && i < 256; i++) {
      const entry = box(movie, at);
      if (!entry) return file;
      if (entry.type === "trak") {
        const track = new DataView(movie.buffer, entry.start, entry.end - entry.start);
        const media = children(track, "mdia")[0];
        const kind = children(media, "hdlr")[0]?.getUint32(8);
        if (kind === 0x736f756e)
          audio.push(at + 4); // soun
        else if (kind === 0x76696465) pictures++; // vide
        const edits = children(children(track, "edts")[0], "elst")[0];
        if (
          edits?.getUint32(4) === 2 &&
          (edits.getUint8(0) === 1 ? edits.getBigInt64(16) === -1n : edits.getInt32(12) === -1)
        )
          delayed = true;
      }
      at = entry.end;
    }
    if (at !== movie.byteLength || !delayed || pictures !== 1 || !audio.length) return file;
    for (const type of audio) movie.setUint32(type, 0x66726565); // free
    return new Blob([file.slice(0, offset), movie, file.slice(offset + movie.byteLength)], {
      type: file.type,
    });
  } catch {
    return file;
  }
}
