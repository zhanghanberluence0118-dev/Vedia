import { webmCoverage } from "./browserWebmCoverage";
import { children, duration, trackSpan } from "./browserRenderTiming";

type View = DataView<ArrayBuffer>;
export interface RequiredMedia {
  /** Last picture sample time and exclusive audio end, in movie seconds. */
  picture?: number;
  sound?: number;
}

// Only inspect a sample table if an mdat explicitly extends beyond EOF.
// Unknown-length streams, intact files and headerless inputs stay on the
// usual decoder path. Do not read or allocate any compressed sample data.
async function shortMovie(file: Blob) {
  let at = 0;
  let header: { start: number; end: number } | undefined;
  for (let i = 0; i < 64 && at + 8 <= file.size; i++) {
    const view = new DataView(await file.slice(at, at + 16).arrayBuffer());
    const kind = view.getUint32(4);
    const size = view.getUint32(0);
    if (!size || (size === 1 && view.byteLength < 16)) return;
    const length = size === 1 ? Number(view.getBigUint64(8)) : size;
    const start = at + (size === 1 ? 16 : 8),
      end = at + length;
    if (end < start) return;
    if (end > file.size) {
      if (kind !== 0x6d646174) return; // mdat
      if (!header || header.end - header.start > 4 * 1024 * 1024) return null;
      return new DataView(await file.slice(header.start, header.end).arrayBuffer());
    }
    if (kind === 0x6d6f6f76) header = { start, end }; // moov
    at = end;
  }
}

// A chunk can contain several samples, and audio/video chunks interleave.
// Count only *complete* samples, including the packet just before a break.
function completePackets(table: View, limit: number) {
  const sizes = children(table, "stsz")[0],
    mapping = children(table, "stsc")[0];
  const wide = children(table, "co64")[0],
    offsets = wide ?? children(table, "stco")[0];
  const fixed = sizes.getUint32(4),
    total = sizes.getUint32(8),
    rows = mapping.getUint32(4);
  const count = offsets.getUint32(4),
    stride = wide ? 8 : 4;
  if (
    !total ||
    !rows ||
    !count ||
    (!fixed && sizes.byteLength !== 12 + total * 4) ||
    mapping.byteLength !== 8 + 12 * rows ||
    mapping.getUint32(8) !== 1 ||
    offsets.byteLength !== 8 + stride * count
  )
    return;
  let index = 0,
    row = 0;
  for (let chunk = 1; chunk <= count; chunk++) {
    if (row + 1 < rows && mapping.getUint32(8 + (row + 1) * 12) === chunk) row++;
    const n = mapping.getUint32(12 + row * 12);
    const pos = 8 + (chunk - 1) * stride;
    let offset = wide ? Number(offsets.getBigUint64(pos)) : offsets.getUint32(pos);
    if (!n || index + n > total || !offset) return;
    if (fixed) {
      const complete = Math.max(0, Math.floor((limit - offset) / fixed));
      if (complete < n) return { index: index + complete, total };
      index += n;
    } else {
      const end = index + n;
      for (; index < end; index++) {
        offset += sizes.getUint32(12 + index * 4);
        if (offset > limit) return { index, total };
      }
    }
  }
  return index === total ? { index, total } : undefined;
}

// A later reference picture may have been copied before two earlier
// B-pictures. Find the earliest missing presentation timestamp, not the
// largest PTS among the packets already available.
function firstMissingPts(table: View, index: number, total: number) {
  const times = children(table, "stts")[0],
    shifts = children(table, "ctts")[0];
  if (
    !times ||
    times.byteLength !== 8 + 8 * times.getUint32(4) ||
    (shifts && (shifts.getUint8(0) > 1 || shifts.byteLength !== 8 + 8 * shifts.getUint32(4)))
  )
    return;
  let p = 8,
    q = 8,
    time = 0,
    n = 0,
    left = 0,
    remaining = 0,
    delta = 0,
    offset = 0,
    earliest = Infinity;
  while (n < total) {
    if (!left) {
      left = times.getUint32(p);
      delta = times.getUint32(p + 4);
      p += 8;
    }
    if (!remaining) {
      if (shifts) {
        remaining = shifts.getUint32(q);
        offset = shifts.getUint8(0) === 1 ? shifts.getInt32(q + 4) : shifts.getUint32(q + 4);
        q += 8;
      } else remaining = total;
    }
    const run = Math.min(left, remaining);
    if (!run || !delta || n + run > total) return;
    if (n + run > index) earliest = Math.min(earliest, time + Math.max(0, index - n) * delta + offset);
    time += run * delta;
    n += run;
    left -= run;
    remaining -= run;
    if (!Number.isSafeInteger(time)) return;
  }
  if (!left && !remaining && p === times.byteLength && (!shifts || q === shifts.byteLength))
    return earliest;
}

function covers(movie: View, limit: number, need: RequiredMedia) {
  const clock = duration(children(movie, "mvhd")[0]);
  if (!clock || children(movie, "mvex").length) return false;
  const tracks = new Map<number, NonNullable<ReturnType<typeof trackSpan>>>();
  const picture = 0x76696465,
    sound = 0x736f756e;
  let origin = Infinity;
  for (const track of children(movie, "trak")) {
    const kind = children(children(track, "mdia")[0], "hdlr")[0]?.getUint32(8);
    if (kind !== picture && kind !== sound) continue;
    const span = trackSpan(track, clock);
    if (!span || tracks.has(kind)) return false;
    tracks.set(kind, span);
    origin = Math.min(origin, span.start);
  }
  for (const [kind, target] of [
    [picture, need.picture],
    [sound, need.sound],
  ] as const) {
    if (target == null) continue;
    const span = tracks.get(kind);
    if (!span) return false;
    const start = span.start - origin;
    if (kind === sound && target <= start) continue;
    const table = children(children(span.media, "minf")[0], "stbl")[0];
    const count = completePackets(table, limit);
    if (!count || !count.index) return false;
    if (count.index === count.total) continue;
    const pts = firstMissingPts(table, count.index, count.total);
    if (pts == null) return false;
    const edge = (pts - span.from) / span.rate;
    if (edge >= span.seconds) continue;
    if (kind === picture ? target >= start + edge : target > start + edge + 1e-6) return false;
  }
  return true;
}

export async function cameraCoverage(file: Blob, need: RequiredMedia) {
  if (file.type === "video/webm" || file.type === "video/x-matroska") return webmCoverage(file, need);
  if (!["video/mp4", "video/quicktime", "audio/mp4"].includes(file.type)) return "intact";
  const movie = await shortMovie(file);
  if (movie === undefined) return "intact";
  try {
    return movie && covers(movie, file.size, need) ? "covered" : "missing";
  } catch {
    // An inconsistent index on a known short copy cannot establish coverage.
    return "missing";
  }
}
