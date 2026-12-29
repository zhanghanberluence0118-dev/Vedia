import type { RenderJob } from "./browserRenderJob";
import { sampleRate, type BrowserRenderPlan } from "./browserRenderPlan";

// One bounded WebM profile. VP8 frames arrive in display order. Opus uses
// 20 ms packets with a decoder delay and a trimmed final packet.
export interface PicturePacket {
  at: number;
  key: boolean;
  data: Uint8Array<ArrayBuffer>;
  color?: VideoColorSpaceInit;
}

export interface OpusTrack {
  header: Uint8Array;
  skip: number;
  discard: number;
  packets: Uint8Array<ArrayBuffer>[];
}

const text = new TextEncoder();
const tickUs = 100;
const ticks = (us: number) => Math.round(us / tickUs);
const nanos = (samples: number) => Math.round((samples * 1e9) / sampleRate);

function uint(value: number, width = 1) {
  while (value >= 2 ** (8 * width)) width++;
  const bytes = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = value & 255;
    value = Math.floor(value / 256);
  }
  return bytes;
}

function float(value: number) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value);
  return bytes;
}

// EBML reserves the all-ones value as "unknown length".
function size(value: number) {
  let width = 1;
  while (value >= 2 ** (width * 7) - 1) width++;
  const bytes = uint(value, width);
  bytes[0] |= 0x80 >>> (width - 1);
  return bytes;
}

// Only small headers and the seek index are assembled in JavaScript.
// Encoded payloads become direct parts of their cluster Blob.
function join(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

const tag = (id: number, bytes: number) => join(uint(id), size(bytes));
function element(id: number, ...parts: Uint8Array[]) {
  return join(
    tag(
      id,
      parts.reduce((sum, p) => sum + p.length, 0),
    ),
    ...parts,
  );
}
const number = (id: number, value: number) => element(id, uint(value));
const string = (id: number, value: string) => element(id, text.encode(value));

const header = element(
  0x1a45dfa3,
  number(0x4286, 1),
  number(0x42f7, 1),
  number(0x42f2, 4),
  number(0x42f3, 8),
  string(0x4282, "webm"),
  number(0x4287, 4),
  number(0x4285, 2),
);
const INFO = 0x1549a966,
  TRACKS = 0x1654ae6b,
  CUES = 0x1c53bb6b;

function colour(color?: VideoColorSpaceInit) {
  // Preserve the encoder's CICP values, especially full vs limited range.
  // Decoding an untagged full-range VP8 stream crushes highlights and shadows.
  const codes = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, "iec61966-2-1": 13 };
  const tags: Uint8Array[] = [];
  const add = (tag: number, key?: keyof typeof codes | null) => {
    if (key && codes[key] !== undefined) tags.push(number(tag, codes[key]));
  };
  add(0x55b1, color?.matrix);
  if (color?.fullRange != null) tags.push(number(0x55b9, color.fullRange ? 2 : 1));
  add(0x55ba, color?.transfer);
  add(0x55bb, color?.primaries);
  return tags.length ? element(0x55b0, ...tags) : new Uint8Array(0);
}

function tracks(plan: BrowserRenderPlan, opus: OpusTrack | null, color?: VideoColorSpaceInit) {
  const video = element(
    0xae,
    number(0xd7, 1),
    number(0x73c5, 1),
    number(0x83, 1),
    number(0x9c, 0),
    string(0x86, "V_VP8"),
    number(0x23e383, Math.round(1e9 / plan.fps)),
    element(0xe0, number(0xb0, plan.width), number(0xba, plan.height), colour(color)),
  );
  if (!opus) return element(TRACKS, video);
  const audio = element(
    0xae,
    number(0xd7, 2),
    number(0x73c5, 2),
    number(0x83, 2),
    number(0x9c, 0),
    string(0x86, "A_OPUS"),
    element(0x63a2, opus.header),
    number(0x56aa, nanos(opus.skip)),
    number(0x56bb, 80_000_000),
    element(0xe1, element(0xb5, float(sampleRate)), number(0x9f, 2)),
  );
  return element(TRACKS, video, audio);
}

function seekHead(info: number, media: number, cues: number) {
  // Fixed-width positions keep the directory's own size constant.
  const seek = (id: number, offset: number) =>
    element(0x4dbb, element(0x53ab, uint(id)), element(0x53ac, uint(offset, 4)));
  return element(0x114d9b74, seek(INFO, info), seek(TRACKS, media), seek(CUES, cues));
}

interface Packet extends PicturePacket {
  track: 1 | 2;
  discard?: number;
}

function cluster(origin: number, packets: Packet[], first: number, end: number) {
  const parts: Uint8Array<ArrayBuffer>[] = [number(0xe7, origin)];
  for (let i = first; i < end; i++) {
    const { at, track, key, data, discard } = packets[i];
    const stamp = ticks(at) - origin;
    if (stamp < 0 || stamp > 32767) throw new Error("视频关键帧间隔异常，无法定位。");
    const block = Uint8Array.of(0x80 | track, stamp >>> 8, stamp & 255, key && !discard ? 0x80 : 0);
    const head = join(tag(discard ? 0xa1 : 0xa3, data.length + block.length), block);
    if (discard) {
      // DiscardPadding is a signed nanosecond value inside a BlockGroup.
      const tail = element(0x75a2, uint(nanos(discard), 8));
      parts.push(tag(0xa0, head.length + data.length + tail.length), head, data, tail);
    } else parts.push(head, data);
  }
  const bytes = parts.reduce((sum, p) => sum + p.length, 0);
  return new Blob([tag(0x1f43b675, bytes), ...parts]);
}

export async function webm(
  plan: BrowserRenderPlan,
  pictures: PicturePacket[],
  opus: OpusTrack | null,
  job: RenderJob,
) {
  if (!pictures[0]?.key || pictures.length !== plan.frames || !!opus !== plan.hasAudio)
    throw new Error("编码器没有输出完整的画面或声音，请缩短选段后重试。");
  const packets: Packet[] = pictures.map((packet) => ({ ...packet, track: 1 }));
  if (opus) {
    for (const [i, data] of opus.packets.entries())
      packets.push({
        track: 2,
        at: i * 20_000,
        data,
        key: true,
        discard: i === opus.packets.length - 1 ? opus.discard : 0,
      });
    packets.sort((a, b) => a.at - b.at || a.track - b.track);
  }
  const info = element(
    INFO,
    number(0x2ad7b1, tickUs * 1000),
    element(0x4489, float(plan.durationUs / tickUs)),
    string(0x4d80, "Vedia"),
    string(0x5741, "Vedia"),
  );
  const media = tracks(plan, opus, pictures[0].color);
  const start = seekHead(0, 0, 0).length;
  const cuesStart = start + info.length + media.length;
  let bytes = 0;
  const keys: { at: number; offset: number }[] = [];
  const clusters: Blob[] = [];
  for (let first = 0; first < packets.length;) {
    const at = ticks(packets[first].at);
    let end = first + 1;
    while (end < packets.length && !(packets[end].track === 1 && packets[end].key)) end++;
    const block = cluster(at, packets, first, end);
    clusters.push(block);
    keys.push({ at, offset: bytes });
    bytes += block.size;
    first = end;
    await job.step(96 + (3 * end) / packets.length);
  }
  // Keep the seek index ahead of the media. Streaming readers can then
  // seek immediately, without scanning for keyframes at the end of a Blob.
  // Fixed-width offsets let us measure Cues before writing its final values.
  const cues = (base: number) =>
    element(
      CUES,
      ...keys.map(({ at, offset }) =>
        element(
          0xbb,
          number(0xb3, at),
          element(0xb7, number(0xf7, 1), element(0xf1, uint(base + offset, 4))),
        ),
      ),
    );
  const index = cues(cuesStart + cues(0).length);
  return new Blob(
    [
      header,
      tag(0x18538067, cuesStart + index.length + bytes),
      seekHead(start, start + info.length, cuesStart),
      info,
      media,
      index,
      ...clusters,
    ],
    { type: "video/webm" },
  );
}
