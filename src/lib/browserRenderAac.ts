import { encodeSamples, mix } from "./browserRenderAudio";
import { RenderJob } from "./browserRenderJob";
import { sampleRate, type RenderTimeline } from "./browserRenderPlan";

const stride = 1024;
export const aacBitrate = 160_000;
const config = { codec: "mp4a.40.2", sampleRate, numberOfChannels: 2, bitrate: aacBitrate };
const unsupported = "当前浏览器无法可靠编码 AAC 立体声，请改用 WebM 或桌面版 MP4。";
export { stride as aacStride, unsupported as noAac };

export interface AacTrack {
  header: Uint8Array;
  skip: number;
  packets: Uint8Array<ArrayBuffer>[];
}

// AudioSpecificConfig: AAC-LC, 48 kHz, stereo, 1024 samples per packet.
function valid(header: Uint8Array) {
  return header.length <= 64 && header[0] === 0x11 && header[1] === 0x90;
}

// AAC priming varies by platform and is not signalled in AudioSpecificConfig.
// Some encoders timestamp the first compressed packet at zero despite priming.
// Round-trip a short, deterministic probe in a separate encoder. Its bytes
// never go to the speakers or to the exported movie.
async function measure(job: RenderJob) {
  const input = new Float32Array(10 * stride);
  const start = 2 * stride;
  const marker = input.subarray(start, start + 512);
  let seed = 123456789,
    energy = 0;
  for (let i = 0; i < marker.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    marker[i] = (seed / 4294967296 - 0.5) * 0.6;
    energy += marker[i] ** 2;
  }
  const { header, packets } = await encodeSamples(
    { left: input, right: input },
    { config, stride, blocks: 10 },
    job,
  );
  if (!valid(header) || packets.length > 16) throw new Error(unsupported);
  const output = new Float32Array(16 * stride);
  let used = 0;
  const decoder = new AudioDecoder({
    output(frame) {
      try {
        if (
          frame.numberOfChannels !== 2 ||
          frame.sampleRate !== sampleRate ||
          used + frame.numberOfFrames > output.length
        )
          return job.fail(unsupported);
        frame.copyTo(output.subarray(used), { planeIndex: 0, format: "f32-planar" });
        used += frame.numberOfFrames;
      } catch {
        job.fail(unsupported);
      } finally {
        frame.close();
      }
    },
    error: () => job.fail(unsupported),
  });
  try {
    decoder.configure({ ...config, description: header });
    for (const [i, data] of packets.entries()) {
      job.check();
      decoder.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: Math.round((i * stride * 1e6) / sampleRate),
          data,
        }),
      );
    }
    await job.wait(decoder.flush(), unsupported);
  } finally {
    if (decoder.state !== "closed") decoder.close();
  }
  // A single clear correlation peak is required to trust the sample offset.
  let best = 0,
    second = 0,
    delay = 0;
  for (let offset = 0; offset <= 4 * stride && offset + start + marker.length <= used; offset++) {
    let score = 0;
    for (let j = 0; j < marker.length; j++) score += marker[j] * output[start + offset + j];
    if (score > best) {
      second = best;
      best = score;
      delay = offset;
    } else second = Math.max(second, score);
  }
  if (best < energy * 0.25 || best < second * 1.4) throw new Error(unsupported);
  return delay;
}

export async function aacDelay(signal?: AbortSignal) {
  const job = new RenderJob({ signal });
  try {
    if (
      typeof AudioEncoder === "undefined" ||
      typeof AudioDecoder === "undefined" ||
      typeof AudioData === "undefined" ||
      typeof EncodedAudioChunk === "undefined" ||
      typeof OfflineAudioContext === "undefined" ||
      !(await job.wait(AudioEncoder.isConfigSupported(config), unsupported)).supported
    )
      throw new Error(unsupported);
    const delay = await measure(job);
    job.check();
    return delay;
  } catch {
    if (signal?.aborted) job.check();
    throw new Error(unsupported);
  } finally {
    job.release();
  }
}

export async function renderAac(
  timeline: RenderTimeline,
  job: RenderJob,
  delay: number,
): Promise<AacTrack> {
  const pcm = await mix(timeline, job);
  // Align the tail to a packet boundary. An MP4 edit list then skips both
  // codec priming and the leading silence, leaving exactly the requested PCM.
  const count = Math.ceil((timeline.samples + delay) / stride);
  const skip = count * stride - timeline.samples;
  const { header, packets } = await encodeSamples(
    pcm,
    { config, stride, leading: skip - delay, blocks: count + 1 },
    job,
  );
  if (!valid(header) || packets.length < count) throw new Error(unsupported);
  return { header, skip, packets: packets.slice(0, count) };
}
