import { webmPictureTiming } from "./browserRenderWebmTiming";

/** A held frame must stay visible through the whole PTS interval. Some
 * HTML video backends instead seek to the next frame in a sparse MP4.
 * Read only an ordinary movie's timing metadata, never its sample payload.
 * Leave ordinary constant-rate inputs and nonstandard edits to the native seek. */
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

export function duration(header: View | undefined) {
  if (!header || header.byteLength < 20 || header.getUint8(0) > 1) return;
  const long = header.getUint8(0) === 1;
  if (long && header.byteLength < 32) return;
  const rate = header.getUint32(long ? 20 : 12);
  const units = long ? Number(header.getBigUint64(24)) : header.getUint32(16);
  if (!rate || !units || !Number.isSafeInteger(units) || (!long && units === 0xffffffff)) return;
  return { rate, seconds: units / rate };
}

export interface PictureTiming {
  source: Blob;
  /** Container time in seconds, relative to its earliest media track. */
  start: number;
  end?: number;
  movieSeconds?: number;
  /** Known constant source cadence, when available for lightweight playback. */
  fps?: number;
  /** Map an absolute sample time to the private or original decoder clock. */
  anchor?: FrameAnchor;
  originalAnchor?: FrameAnchor;
}

type Clock = { rate: number; seconds: number };

/** One media edit with optional leading gap. The edit length uses movie
 * ticks, but the in point is measured on the individual track's clock. */
export function trackSpan(track: View, clock: Clock) {
  const media = children(track, "mdia")[0];
  const header = duration(children(media, "mdhd")[0]);
  if (!header) return;
  const edit = children(children(track, "edts")[0], "elst")[0];
  let start = 0,
    seconds = header.seconds,
    from = 0;
  if (edit) {
    const version = edit.getUint8(0),
      count = edit.getUint32(4);
    const stride = version === 1 ? 20 : 12;
    if (version > 1 || count < 1 || count > 2 || edit.byteLength !== 8 + count * stride) return;
    for (let i = 0; i < count; i++) {
      const at = 8 + i * stride;
      const length = version ? Number(edit.getBigUint64(at)) : edit.getUint32(at);
      from = version ? Number(edit.getBigInt64(at + 8)) : edit.getInt32(at + 4);
      if (
        !Number.isSafeInteger(length) ||
        !Number.isSafeInteger(from) ||
        edit.getUint32(at + stride - 4) !== 65536
      )
        return;
      if (i < count - 1) {
        if (from !== -1) return;
        start = length / clock.rate;
      } else {
        if (from < 0 || !length) return;
        seconds = length / clock.rate;
      }
    }
  }
  return { start, seconds, from, rate: header.rate, mediaSeconds: header.seconds, media, edit };
}
type Span = NonNullable<ReturnType<typeof trackSpan>>;

function cellAnchor(video: Span, length: number, adjust: boolean): FrameAnchor | undefined {
  const table = children(children(video.media, "minf")[0], "stbl")[0];
  const durations = children(table, "stts")[0];
  const rows = durations?.getUint32(4);
  if (!durations || !rows || rows * 8 + 8 !== durations.byteLength) return;
  const scale = video.rate;
  const inside = (start: number, stop: number) =>
    start + Math.min(0.001, Math.max(0, (Math.min(length, stop) - start) / 4));
  const tick = (seconds: number) => Math.max(0, Math.min(length - 1e-6, seconds)) * scale;
  // Constant-rate tracks need no per-sample allocation. A shortened
  // visual track still needs a stable seek inside its last visible frame.
  if (rows === 1) {
    if (!adjust) return;
    const count = durations.getUint32(8),
      delta = durations.getUint32(12);
    if (!count || !delta) return;
    return (seconds) => {
      const index = Math.min(count - 1, Math.floor(tick(seconds) / delta));
      return inside((index * delta) / scale, ((index + 1) * delta) / scale);
    };
  }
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
  if (video.from !== pts[0]) return;
  const step = pts[1] - pts[0];
  if (!adjust && !pts.some((t, i) => i > 1 && Math.abs(t - pts[i - 1] - step) > 1)) return;
  return (seconds) => {
    const at = tick(seconds) + pts[0];
    let lo = 0,
      hi = count;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (pts[mid] <= at) lo = mid;
      else hi = mid;
    }
    const next = hi < count ? (pts[hi] - pts[0]) / scale : length;
    return inside((pts[lo] - pts[0]) / scale, next);
  };
}

/** Presentation length from the sample table. FFmpeg 8 remuxes can rewrite
 * mdhd/elst to max(pts + decode duration), which overstates a reordered VFR
 * track. The last decoded sample's duration is the remaining hold after the
 * last presented timestamp; earlier frames already end at the next PTS. */
function sampleSeconds(video: Span) {
  const table = children(children(video.media, "minf")[0], "stbl")[0];
  const durations = children(table, "stts")[0];
  const rows = durations?.getUint32(4);
  if (!durations || !rows || rows * 8 + 8 !== durations.byteLength) return;
  const pts: number[] = [];
  let time = 0,
    lastDecode = 0;
  for (let i = 8; i < durations.byteLength; i += 8) {
    const count = durations.getUint32(i),
      delta = durations.getUint32(i + 4);
    if (!count || !delta) return;
    for (let left = count; left; left--) {
      pts.push(time);
      time += delta;
      lastDecode = delta;
    }
  }
  if (!pts.length || pts.length > 120_000) return;
  const offsets = children(table, "ctts")[0];
  if (offsets) {
    if (offsets.getUint32(4) * 8 + 8 !== offsets.byteLength) return;
    let j = 0;
    for (let i = 8; i < offsets.byteLength; i += 8) {
      const end = j + offsets.getUint32(i);
      if (end > pts.length) return;
      const skip = offsets.getUint8(0) === 1 ? offsets.getInt32(i + 4) : offsets.getUint32(i + 4);
      while (j < end) pts[j++] += skip;
    }
    if (j !== pts.length) return;
  }
  let first = pts[0],
    last = pts[0];
  for (const point of pts) {
    if (point < first) first = point;
    if (point > last) last = point;
  }
  if (video.from !== first || !(lastDecode > 0)) return;
  const ticks = last - first + lastDecode;
  if (!(ticks > 0) || !Number.isSafeInteger(ticks)) return;
  return ticks / video.rate;
}

function pictureClock(movie: View) {
  if (children(movie, "mvex").length) return;
  const mvhd = children(movie, "mvhd")[0];
  const clock = duration(mvhd);
  if (!clock) return;
  let video: Span | undefined, tkhd: View | undefined;
  const audio: number[] = [];
  let soundStart = Infinity,
    soundEnd = 0,
    at = 0;
  for (let i = 0; at < movie.byteLength && i < 256; i++) {
    const entry = box(movie, at);
    if (!entry) return;
    if (entry.type === "trak") {
      const track = new DataView(movie.buffer, movie.byteOffset + entry.start, entry.end - entry.start);
      const kind = children(children(track, "mdia")[0], "hdlr")[0]?.getUint32(8);
      if (kind === 0x76696465) {
        // vide
        if (video) return;
        video = trackSpan(track, clock);
        if (!video) return;
        tkhd = children(track, "tkhd")[0];
      } else if (kind === 0x736f756e) {
        // soun
        const sound = trackSpan(track, clock);
        if (!sound) return;
        audio.push(at + 4);
        const begin = Math.round(sound.start * sound.rate) / sound.rate;
        soundStart = Math.min(soundStart, begin);
        soundEnd = Math.max(soundEnd, begin + sound.seconds);
      }
    }
    at = entry.end;
  }
  if (at !== movie.byteLength || !video || !tkhd) return;
  // FFmpeg subtracts the file's first timestamp. A camera may have a gap
  // on either track or on both. Convert the gap to video ticks first.
  const base = Math.round(video.start * video.rate) / video.rate;
  const origin = Math.min(base, soundStart);
  const headerLength = Math.min(video.seconds, video.mediaSeconds);
  const sampled = sampleSeconds(video);
  const length = sampled && sampled > 0 ? Math.min(headerLength, sampled) : headerLength;
  const tolerance = 1 / clock.rate + 0.002;
  const headerMovie = Math.max(base + headerLength, soundEnd);
  const sampleMovie = Math.max(base + length, soundEnd);
  if (
    !(length > 0) ||
    (Math.abs(headerMovie - clock.seconds) > tolerance &&
      Math.abs(sampleMovie - clock.seconds) > tolerance)
  )
    return;
  const start = base - origin,
    end = start + length;
  const movieSeconds = sampleMovie - origin;
  // Seeking past the last audio packet can stop an otherwise intact
  // video on WebKit, even without an initial gap. Sound is decoded once
  // by the mixer, so never make the picture seek depend on those packets.
  const isolate = video.start > 0 || audio.length > 0;
  const adjust = isolate || movieSeconds > end + 0.001;
  const cell = cellAnchor(video, length, adjust);
  const anchor: FrameAnchor | undefined = cell
    ? (seconds) => cell(seconds - start)
    : adjust
      ? (seconds) => Math.max(0, Math.min(length - 0.001, seconds - start))
      : undefined;
  const originalAnchor = anchor && base > 0 ? (seconds: number) => base + anchor(seconds) : anchor;
  return {
    start,
    end,
    movieSeconds,
    anchor,
    originalAnchor,
    isolate,
    audio,
    mvhd,
    tkhd,
    rate: clock.rate,
    length,
    video,
  };
}

async function movieHeader(file: Blob) {
  if (file.type !== "video/mp4" && file.type !== "video/quicktime") return;
  let at = 0;
  for (let i = 0; i < 16 && at + 8 <= file.size; i++) {
    let bytes = new DataView(await file.slice(at, at + 8).arrayBuffer());
    if (bytes.getUint32(0) === 1) bytes = new DataView(await file.slice(at, at + 16).arrayBuffer());
    const b = box(bytes, 0, file.size - at);
    if (!b) return;
    if (b.type === "moov") {
      if (b.end > 2 * 1024 * 1024) return;
      const movie = await file.slice(at + b.start, at + b.end).arrayBuffer();
      return { movie: new DataView(movie), offset: at + b.start };
    }
    at += b.end;
  }
}

function setLength(view: View, short: number, long: number, value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw RangeError();
  if (view.getUint8(0) === 1) view.setBigUint64(long, BigInt(value));
  else if (value <= 0xffffffff) view.setUint32(short, value);
  else throw RangeError();
}

/** Map movie times to safe seeks in a local picture stream. */
export async function pictureTiming(file: Blob): Promise<PictureTiming> {
  if (file.type === "video/webm") return webmPictureTiming(file);
  const fallback = { source: file, start: 0 };
  try {
    const header = await movieHeader(file);
    if (!header) return fallback;
    const { movie, offset } = header;
    const clock = pictureClock(movie);
    if (!clock) return fallback;
    const { start, end, movieSeconds, anchor, originalAnchor, video, length } = clock;
    const table = children(children(video.media, "minf")[0], "stbl")[0];
    const durations = children(table, "stts")[0];
    const delta =
      durations?.byteLength === 16 && durations.getUint32(4) === 1 ? durations.getUint32(12) : 0;
    const fps = delta ? video.rate / delta : undefined;
    const span = { start, end, movieSeconds, originalAnchor, fps };
    if (!clock.isolate) return { ...span, anchor: originalAnchor, source: file };
    // WebKit can stall before loadedmetadata on delayed camera tracks.
    // Hide sound only in this decoder's private copy of the movie header.
    // No original bytes are rewritten or media samples copied.
    for (const type of clock.audio) movie.setUint32(type, 0x66726565); // free
    // Keeping an empty leading edit can make tail seeks return frame 0.
    // Anchor on the original clock but seek the isolated stream from zero.
    if (video.start > 0 && video.edit) setLength(video.edit, 8, 8, 0);
    const units = Math.round(length * clock.rate);
    setLength(clock.mvhd, 16, 24, units);
    setLength(clock.tkhd, 20, 28, units);
    const source = new Blob([file.slice(0, offset), movie, file.slice(offset + movie.byteLength)], {
      type: file.type,
    });
    return { ...span, anchor, source };
  } catch {
    return fallback;
  }
}
