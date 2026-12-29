import { ebml } from "./browserMediaWebm";
import { sampleRate } from "./browserRenderPlan";
import { box, children, duration, trackSpan } from "./browserRenderTiming";

// decodeAudioData decodes a track in isolation. A delayed in-camera track
// needs to be placed back on the picture's clock before applying a trim.
// Times below are expressed in *output samples*, except for movieSeconds.
export interface SoundTime {
  start: number;
  span?: number;
  movieSeconds?: number;
  priming?: number;
}
type View = DataView<ArrayBuffer>;

function isoTime(data: View): SoundTime | undefined {
  let movie: View | undefined,
    offset = 0;
  for (let i = 0; i < 32 && offset < data.byteLength; i++) {
    const entry = box(data, offset);
    if (!entry) return;
    if (entry.type === "moov") {
      movie = new DataView(data.buffer, entry.start, entry.end - entry.start);
      break;
    }
    offset = entry.end;
  }
  if (!movie || children(movie, "mvex").length) return;
  const clock = duration(children(movie, "mvhd")[0]);
  if (!clock) return;
  let sound: SoundTime | undefined;
  let pictures = 0;
  for (const track of children(movie, "trak")) {
    const media = children(track, "mdia")[0];
    const kind = children(media, "hdlr")[0]?.getUint32(8);
    if (kind === 0x76696465) pictures++; // vide
    if (kind !== 0x736f756e) continue; // soun
    if (sound) return;
    const span = trackSpan(track, clock);
    if (!span) return;
    const { start } = span;
    // An audio edit can begin after codec priming. Keep the real samples
    // if the coarser movie timebase rounds a partial packet up.
    const seconds = Math.min(span.seconds, span.mediaSeconds - span.from / span.rate);
    if (!(seconds > 0) || start + seconds > clock.seconds + 1 / clock.rate + 0.001) return;
    sound = {
      start: Math.round(start * sampleRate),
      span: Math.round(seconds * sampleRate),
      movieSeconds: clock.seconds,
    };
  }
  return pictures === 1 ? sound : undefined;
}

// Confirm the duration from the Opus TOC (RFC 6716 §3.1) rather than
// repeating an input timestamp that some encoders attach to multiple outputs.
export function packetSamples(bytes: Uint8Array) {
  const config = bytes[0] >>> 3;
  const size =
    config >= 16
      ? 120 << (config & 3)
      : config >= 12
        ? 480 << (config & 1)
        : [480, 960, 1920, 2880][config & 3];
  const code = bytes[0] & 3;
  return size * (code === 0 ? 1 : code === 3 ? bytes[1] & 63 : 2);
}

function webmTime(view: View): SoundTime | undefined {
  const { elements, width, uint } = ebml;
  // Walk the declared segment length with a fixed per-movie budget.
  // Compressed video payloads are skipped without reading their contents.
  const root = elements(view, { start: 0, end: view.byteLength });
  let budget = 100_000;
  for (const item of root) {
    if (--budget < 0) return;
    if (item.id !== 0x18538067) continue;
    let ticks = 0;
    const seconds = () => {
      const n = (ticks * unit) / 1e9;
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    let unit = 1_000_000,
      track = 0,
      priming = 0,
      pictures = 0;
    let codec = "",
      packets = 0,
      padding = 0,
      known = true;
    let first: number | undefined, second: number | undefined;
    for (const child of elements(view, item)) {
      if (--budget < 0) return;
      if (child.id === 0x1549a966) {
        for (const info of elements(view, child)) {
          if (--budget < 0) return;
          if (info.id === 0x4489) {
            const size = info.end - info.start;
            if (size === 4) ticks = view.getFloat32(info.start);
            if (size === 8) ticks = view.getFloat64(info.start);
          }
          if (info.id === 0x2ad7b1 && info.end - info.start <= 8)
            unit = uint(view, info.start, info.end);
        }
      }
      if (child.id === 0x1654ae6b) {
        for (const entry of elements(view, child)) {
          if (--budget < 0) return;
          if (entry.id !== 0xae) continue;
          let id = 0,
            kind = 0,
            delay = 0,
            format = "";
          for (const field of elements(view, entry)) {
            if (--budget < 0) return;
            const length = field.end - field.start;
            if (field.id === 0x86 && length <= 24)
              format = String.fromCharCode(...new Uint8Array(view.buffer, field.start, length));
            if (length > 8) continue;
            if (field.id === 0xd7) id = uint(view, field.start, field.end);
            if (field.id === 0x83) kind = uint(view, field.start, field.end);
            if (field.id === 0x56aa) delay = uint(view, field.start, field.end);
          }
          if (kind === 1) pictures++;
          if (kind === 2) {
            if (track || !id || delay > 1e9) return;
            track = id;
            codec = format;
            priming = Math.round((delay * sampleRate) / 1e9);
          }
        }
      }
      if (child.id !== 0x1f43b675) continue;
      if (!track || pictures !== 1 || !unit || (codec !== "A_OPUS" && codec !== "A_VORBIS")) return;
      let time = 0;
      for (const row of elements(view, child)) {
        if (--budget < 0) return;
        if (row.id === 0xe7 && row.end - row.start <= 8) time = uint(view, row.start, row.end);
        let block = row.id === 0xa3 ? row : undefined,
          discard = 0;
        if (row.id === 0xa0) {
          for (const part of elements(view, row)) {
            if (--budget < 0) return;
            if (part.id === 0xa1) block = part;
            if (part.id === 0x75a2 && part.end - part.start <= 8)
              discard = uint(view, part.start, part.end);
          }
        }
        if (!block) continue;
        const bytes = width(view.getUint8(block.start));
        const at = block.start + bytes;
        if (bytes > 8 || at + 4 > block.end || uint(view, block.start, at, 255 >> bytes) !== track)
          continue;
        const stamp = (time + view.getInt16(at)) * unit;
        if (!Number.isSafeInteger(stamp)) return;
        if (first === undefined) first = stamp;
        else if (second === undefined) second = stamp;
        if (codec === "A_VORBIS" && second !== undefined) {
          // The first Vorbis packet primes overlap-add. Its timestamp precedes
          // the first decoded PCM in ordinary single-packet WebM blocks.
          return {
            start: Math.round((Math.max(0, second) * sampleRate) / 1e9),
            movieSeconds: seconds(),
          };
        }
        if (view.getUint8(at + 2) & 6 || discard > 1e9) known = false; // lacing / negative padding
        if (known) {
          const n = packetSamples(new Uint8Array(view.buffer, at + 3, block.end - at - 3));
          if (n <= 0 || n > 5760) known = false;
          packets += n;
          padding += Math.round((discard * sampleRate) / 1e9);
        }
      }
    }
    if (first === undefined || codec !== "A_OPUS") return;
    const start = Math.round((Math.max(0, first) * sampleRate) / 1e9);
    const span = packets - priming - padding;
    const movieSeconds = seconds();
    return known && span > 0 ? { start, span, priming, movieSeconds } : { start, movieSeconds };
  }
}

export function cameraClock(bytes: ArrayBuffer): SoundTime | undefined {
  try {
    const view = new DataView(bytes);
    const time = view.getUint32(0) === 0x1a45dfa3 ? webmTime(view) : isoTime(view);
    return time && Number.isSafeInteger(time.start) && time.start >= 0 ? time : undefined;
  } catch {
    // Truncated or unusual box hierarchies are left to the media decoder.
    return;
  }
}

export function soundOrigin(time: SoundTime, length: number) {
  const { start, span, priming } = time;
  if (!span || !start) return start;
  // Some decoders already materialize the leading gap. Compare lengths
  // using the edit duration, never by measuring silence in the recording.
  const extra = length - span;
  const nearest = priming && Math.abs(extra - priming) < Math.abs(extra) ? priming : 0;
  if (
    Math.abs(extra - start) < Math.abs(extra - nearest) &&
    Math.abs(extra - start) <= sampleRate / 1000
  )
    return 0;
  if (nearest && Math.abs(extra - nearest) <= sampleRate / 1000) return start - nearest;
  return start;
}
