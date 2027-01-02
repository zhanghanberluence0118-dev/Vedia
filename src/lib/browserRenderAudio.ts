import type { Asset } from "../types/vedia";
import { copyDescription, maxEncodedBytes, type RenderJob } from "./browserRenderJob";
import { withMedia } from "./browserRenderMedia";
import { pcmReader, type SoundReader } from "./browserRenderPcm";
import { finishBrowserMix } from "./mixFinish";
import { maxAudioUs, sampleRate, type RenderSound, type RenderTimeline } from "./browserRenderPlan";
import { cameraClock, packetSamples, soundOrigin } from "./browserRenderSoundTime";
import type { OpusTrack } from "./browserRenderWebm";

const packet = 960; // 20 ms at 48 kHz
export const opusConfig: AudioEncoderConfig = {
  codec: "opus",
  sampleRate,
  numberOfChannels: 2,
  bitrate: 160_000,
};

async function decode(
  asset: Asset,
  job: RenderJob,
  context: OfflineAudioContext,
): Promise<SoundReader> {
  const label = "「" + asset.file_name + "」";
  const file = job.source(asset);
  if (file.type === "audio/wav") {
    const reader = await pcmReader(file, label, job, context);
    if (reader) return reader;
  }
  if (file.size > maxEncodedBytes || asset.duration_us > maxAudioUs)
    throw new Error(label + "无法分段解码且超过 3 分钟或 96 MiB，请缩短原件或使用桌面版。");
  const bytes = await job.wait(file.arrayBuffer(), "无法完整读取" + label + "。");
  // Normal MP4/MOV edits provide a reliable container time even when
  // WebKit cannot start both streams simultaneously in a media element.
  const clock = asset.kind === "video" ? cameraClock(bytes) : undefined;
  const duration = clock?.movieSeconds ?? (await withMedia(asset, job, async (el) => el.duration));
  if (duration * 1e6 > maxAudioUs + 1000)
    throw new Error(label + "音频超过 3 分钟，请缩短原件或使用桌面版。");
  const buffer = await job.wait(
    context.decodeAudioData(bytes),
    label + "的声音无法在本机解码，请检查文件或使用桌面版。",
    45_000,
  );
  if (buffer.sampleRate !== sampleRate || !buffer.length || buffer.numberOfChannels > 2)
    throw new Error(label + "无法转换为单声道或立体声，请使用桌面版。");
  const start = clock ? soundOrigin(clock, buffer.length) : 0;
  // A partial copy can still have the complete selected head. Its sample
  // table was checked before decoding. Require every selected sample too.
  const through = job.requiredAudioSamples(asset);
  if (
    clock?.span &&
    (through === undefined
      ? buffer.length + 2 * packet < clock.span
      : buffer.length + 1 < Math.min(clock.span, through - start))
  )
    throw Error(label + "的同期声短于文件声明的时长，请检查原片或使用桌面版。");
  const window = { buffer, start, end: start + buffer.length };
  // An identified camera track may legitimately end before the picture.
  // Keep that part silent. A shortened audio-only file is still an error.
  return async (at) => (clock || at < window.end ? window : null);
}

// Add one source at a time to the bounded stereo timeline, releasing its
// decoded buffer before moving to the next source.
export async function mix(timeline: RenderTimeline, job: RenderJob) {
  const groups = new Map<string, RenderSound[]>();
  let work = 0;
  for (const cue of timeline.sounds) {
    const key = cue.asset.source_path;
    const cues = groups.get(key) ?? [];
    cues.push(cue);
    groups.set(key, cues);
    work += cue.samples;
  }
  const context = new OfflineAudioContext(2, 1, sampleRate);
  const left = new Float32Array(timeline.samples);
  const right = new Float32Array(timeline.samples);
  const musicLeft = new Float32Array(timeline.samples);
  const musicRight = new Float32Array(timeline.samples);
  let done = 0;
  for (const cues of groups.values()) {
    const asset = cues[0].asset;
    const read = await decode(asset, job, context);
    for (const cue of cues) {
      for (let block = 0; block < cue.samples;) {
        const window = await read(cue.from + block);
        if (!window) {
          // Browser resamplers and container padding can differ by a few samples.
          if (block > 0 && cue.samples - block <= packet) break;
          throw new Error("「" + asset.file_name + "」的音频短于所选范围，请检查入点和出点。");
        }
        // Intersect the cue with the decoded samples. Leave silent gaps
        // untouched in the accumulator so other tracks remain audible.
        const first = Math.max(block, window.start - cue.from);
        if (first >= cue.samples || window.end <= cue.from + first) {
          done += cue.samples - block;
          await job.step(5 + (15 * done) / work);
          break;
        }
        const mono = window.buffer.numberOfChannels === 1;
        const l = window.buffer.getChannelData(0);
        const r = mono ? l : window.buffer.getChannelData(1);
        // The desktop stereo downmix treats a mono channel as center.
        const level = cue.volume * (mono ? Math.SQRT1_2 : 1);
        const end = Math.min(first + 32_768, cue.samples, window.end - cue.from);
        for (let i = first; i < end; i++) {
          const t = cue.elapsed + i;
          let gain = level;
          if (t < cue.head) gain *= t / cue.head;
          else if (cue.tail && t > cue.total - cue.tail)
            gain *= Math.max(0, (cue.total - t) / cue.tail);
          const index = cue.from + i - window.start;
          const destL = cue.music ? musicLeft : left;
          const destR = cue.music ? musicRight : right;
          destL[cue.start + i] += l[index] * gain;
          destR[cue.start + i] += r[index] * gain;
        }
        done += end - block;
        block = end;
        await job.step(5 + (15 * done) / work);
      }
    }
  }
  if (!timeline.project?.episodes) {
    for (let i = 0; i < left.length; i++) {
      left[i] += musicLeft[i];
      right[i] += musicRight[i];
    }
    return { left, right };
  }
  return finishBrowserMix(
    timeline.project,
    { left, right },
    { left: musicLeft, right: musicRight },
    sampleRate,
    timeline.startUs ?? 0,
  );
}

interface AudioBlocks {
  config: AudioEncoderConfig;
  stride: number;
  blocks: number;
  leading?: number;
}

const message = "浏览器未能完整编码声音，请缩短选段或使用桌面版。";

export async function encodeSamples(
  { left, right }: { left: Float32Array; right: Float32Array },
  { config, stride, blocks, leading = 0 }: AudioBlocks,
  job: RenderJob,
) {
  const packets: Uint8Array<ArrayBuffer>[] = [];
  let header = new Uint8Array(0);
  const encoder = new AudioEncoder({
    output(chunk, metadata) {
      const description = metadata?.decoderConfig?.description;
      if (description && !header.length) header = copyDescription(description);
      const bytes = job.packet(chunk);
      if (!bytes || (config.codec === "opus" && packetSamples(bytes) !== stride)) job.fail(message);
      else packets.push(bytes);
    },
    error: () => job.fail(message),
  });
  try {
    encoder.configure(config);
    for (let b = 0; b < blocks; b++) {
      await job.ready(encoder);
      const from = b * stride - leading;
      const data = new Float32Array(stride * 2);
      for (let i = Math.max(0, -from); i < stride && from + i < left.length; i++) {
        if (!Number.isFinite(left[from + i]) || !Number.isFinite(right[from + i]))
          throw new Error(message);
        data[i] = Math.min(1, Math.max(-1, left[from + i]));
        data[stride + i] = Math.min(1, Math.max(-1, right[from + i]));
      }
      const frame = new AudioData({
        format: "f32-planar",
        numberOfFrames: stride,
        numberOfChannels: 2,
        sampleRate,
        timestamp: Math.round((b * stride * 1e6) / sampleRate),
        data,
      });
      try {
        encoder.encode(frame);
      } finally {
        frame.close();
      }
      await job.step(20 + (5 * (b + 1)) / blocks);
    }
    await job.wait(encoder.flush(), message);
  } catch {
    job.check();
    throw new Error(message);
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
  return { header, packets };
}

export async function renderSound(timeline: RenderTimeline, job: RenderJob): Promise<OpusTrack | null> {
  if (!timeline.plan.hasAudio) return null;
  const pcm = await mix(timeline, job);
  // WebKit may flush without producing a delay-compensation packet.
  // Feed an extra silent packet, then trim to the exact sample clock.
  const blocks = Math.ceil(timeline.samples / packet) + 1;
  const { header, packets } = await encodeSamples(
    pcm,
    { config: opusConfig, stride: packet, blocks },
    job,
  );
  if (
    header.length !== 19 ||
    String.fromCharCode(...header.subarray(0, 8)) !== "OpusHead" ||
    header[9] !== 2 ||
    header[18] !== 0
  )
    throw new Error(message);
  const skip = header[10] + header[11] * 256;
  const need = Math.ceil((timeline.samples + skip) / packet);
  if (packets.length < need) throw new Error(message);
  return {
    header,
    skip,
    packets: packets.slice(0, need),
    discard: need * packet - timeline.samples - skip,
  };
}
