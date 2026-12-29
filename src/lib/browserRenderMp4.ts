import { aacBitrate, aacStride, type AacTrack } from "./browserRenderAac";
import { colorCodes, type renderPictures } from "./browserRenderFrames";
import type { RenderJob } from "./browserRenderJob";
import { sampleRate, type RenderTimeline } from "./browserRenderPlan";
import { projectRate } from "./time";

// One non-fragmented, fast-start ISO BMFF profile. All samples are local,
// in display order, and below the render job's 32-bit size and offset limits.
type Video = Awaited<ReturnType<typeof renderPictures>>;
interface Sample {
  at: number;
  offset: number;
  data: Uint8Array<ArrayBuffer>;
}
interface Track {
  samples: Sample[];
  entry: Uint8Array;
  clock: number;
  delta: number;
  skip: number;
  keys?: number[];
}

const zeros = (n: number) => new Uint8Array(n);
const text = (value: string) => new TextEncoder().encode(value);
const shorts = (...numbers: number[]) => Uint8Array.from(numbers.flatMap((n) => [n >>> 8, n]));
function words(...numbers: number[]) {
  const bytes = zeros(numbers.length * 4);
  const view = new DataView(bytes.buffer);
  numbers.forEach((n, i) => view.setUint32(i * 4, n));
  return bytes;
}
function join(...parts: Uint8Array[]) {
  const out = zeros(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
function box(type: string, ...parts: Uint8Array[]) {
  return join(words(8 + parts.reduce((n, p) => n + p.length, 0)), text(type), ...parts);
}
const full = (type: string, flags: number, ...parts: Uint8Array[]) => box(type, words(flags), ...parts);
const counted = (type: string, count: number, ...parts: Uint8Array[]) =>
  full(type, 0, words(count), ...parts);
const ftyp = box("ftyp", text("isom"), words(512), text("isomiso2avc1mp41"));
const dinf = box("dinf", counted("dref", 1, full("url ", 1)));
const matrix = words(65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000);
const local = join(zeros(6), shorts(1));

function pictureEntry({ packets, description }: Video, width: number, height: number) {
  const c = packets[0].color;
  const color = c
    ? box(
        "colr",
        text("nclx"),
        shorts(
          c.primaries ? (colorCodes[c.primaries] ?? 2) : 2,
          c.transfer ? (colorCodes[c.transfer] ?? 2) : 2,
          c.matrix ? (colorCodes[c.matrix] ?? 2) : 2,
        ),
        Uint8Array.of(c.fullRange ? 128 : 0),
      )
    : zeros(0);
  return box(
    "avc1",
    local,
    zeros(16),
    shorts(width, height),
    words(0x00480000, 0x00480000, 0),
    shorts(1),
    zeros(32),
    shorts(24, 65535),
    box("avcC", description),
    color,
  );
}

function audioEntry(header: Uint8Array) {
  // Short MPEG-4 descriptors for AAC-LC and its AudioSpecificConfig.
  const descriptor = (tag: number, ...parts: Uint8Array[]) => {
    const body = join(...parts);
    if (body.length >= 128) throw new Error("无法封装此 AAC 配置，请改用 WebM。");
    return join(Uint8Array.of(tag, body.length), body);
  };
  const decoder = descriptor(
    4,
    Uint8Array.of(0x40, 0x15, 0, 0, 0),
    words(aacBitrate, aacBitrate),
    descriptor(5, header),
  );
  const esds = full(
    "esds",
    0,
    descriptor(3, Uint8Array.of(0, 2, 0), decoder, descriptor(6, Uint8Array.of(2))),
  );
  return box("mp4a", local, zeros(8), shorts(2, 16, 0, 0), words(sampleRate * 65536), esds);
}

function frameClock(rate: string, frames: number) {
  const [n, d] = projectRate(rate).split("/").map(Number);
  let a = n,
    b = d;
  while (b) [a, b] = [b, a % b];
  const clock = n / a,
    delta = d / a;
  if (clock > 0xffffffff || frames * delta > 0xffffffff)
    throw new Error("MP4 无法表示当前工程帧率，请改用 WebM。");
  return { clock, delta };
}

export async function mp4(
  timeline: RenderTimeline,
  rate: string,
  video: Video,
  audio: AacTrack | null,
  job: RenderJob,
) {
  const { width, height, frames, hasAudio } = timeline.plan;
  if (hasAudio !== !!audio) throw new Error("缺少所需的 AAC 音轨，无法导出 MP4。");
  const duration = Math.max(1, timeline.samples);
  const tracks: Track[] = [
    {
      ...frameClock(rate, frames),
      skip: 0,
      entry: pictureEntry(video, width, height),
      keys: video.packets.flatMap((p, i) => (p.key ? [i + 1] : [])),
      samples: video.packets.map(({ at, data }) => ({ at, data, offset: 0 })),
    },
  ];
  if (audio)
    tracks.push({
      clock: sampleRate,
      delta: aacStride,
      skip: audio.skip,
      entry: audioEntry(audio.header),
      samples: audio.packets.map((data, i) => ({
        at: ((i * aacStride - audio.skip) * 1e6) / sampleRate,
        data,
        offset: 0,
      })),
    });
  // One sample per chunk. Timestamp interleaving limits seek and read-ahead.
  const payload = tracks.flatMap((t) => t.samples).sort((a, b) => a.at - b.at);
  let bytes = 0;
  for (const sample of payload) {
    sample.offset = bytes;
    bytes += sample.data.length;
  }
  await job.step(96);

  function trak({ entry, clock, delta, samples, keys, skip }: Track, base: number) {
    const n = samples.length;
    const tkhd = full(
      "tkhd",
      7,
      words(0, 0, keys ? 1 : 2, 0, duration),
      zeros(12),
      shorts(keys ? 0 : 256, 0),
      matrix,
      keys ? words(width * 65536, height * 65536) : zeros(8),
    );
    const edit = skip ? box("edts", counted("elst", 1, words(duration, skip, 65536))) : zeros(0);
    const mdhd = full("mdhd", 0, words(0, 0, clock, n * delta), shorts(0x55c4, 0));
    const hdlr = full(
      "hdlr",
      0,
      words(0),
      text(keys ? "vide" : "soun"),
      zeros(12),
      text(keys ? "Video\0" : "Audio\0"),
    );
    const header = keys ? full("vmhd", 1, zeros(8)) : full("smhd", 0, zeros(4));
    const table = box(
      "stbl",
      counted("stsd", 1, entry),
      counted("stts", 1, words(n, delta)),
      keys ? counted("stss", keys.length, words(...keys)) : zeros(0),
      counted("stsc", 1, words(1, 1, 1)),
      full("stsz", 0, words(0, n, ...samples.map((s) => s.data.length))),
      counted("stco", n, words(...samples.map((s) => s.offset + base))),
    );
    return box("trak", tkhd, edit, box("mdia", mdhd, hdlr, box("minf", header, dinf, table)));
  }

  const mvhd = full(
    "mvhd",
    0,
    words(0, 0, sampleRate, duration, 65536),
    shorts(256),
    zeros(10),
    matrix,
    zeros(24),
    words(tracks.length + 1),
  );
  // stco has fixed-width entries, so measuring moov first gives the exact
  // payload base without a second copy of the encoded samples.
  const movie = (base: number) => box("moov", mvhd, ...tracks.map((t) => trak(t, base)));
  const moov = movie(ftyp.length + movie(0).length + 8);
  const parts: BlobPart[] = [ftyp, moov, words(bytes + 8), text("mdat")];
  for (let i = 0; i < payload.length; i += 128) {
    parts.push(new Blob(payload.slice(i, i + 128).map((p) => p.data)));
    await job.step(97 + (2 * i) / payload.length);
  }
  return new Blob(parts, { type: "video/mp4" });
}
