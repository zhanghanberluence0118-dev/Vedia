import { pcmSample, wavInfo } from "./browserMediaWaveform";
import type { RenderJob } from "./browserRenderJob";
import { sampleRate } from "./browserRenderPlan";

type PcmInfo = NonNullable<Awaited<ReturnType<typeof wavInfo>>>;
interface DecodedWindow {
  buffer: AudioBuffer;
  start: number;
  end: number;
}
export type SoundReader = (at: number) => Promise<DecodedWindow | null>;

// Supply a conventional PCM/IEEE-float WAV header for a selected byte range.
// The browser still performs the sample format conversion and resampling.
function header(info: PcmInfo, bytes: number) {
  const out = new Uint8Array(44);
  const view = new DataView(out.buffer);
  const text = new TextEncoder();
  out.set(text.encode("RIFF"));
  view.setUint32(4, bytes + 36 + (bytes & 1), true);
  out.set(text.encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, info.format, true);
  view.setUint16(22, info.channels, true);
  view.setUint32(24, info.sampleRate, true);
  view.setUint32(28, info.sampleRate * info.align, true);
  view.setUint16(32, info.align, true);
  view.setUint16(34, info.bytes * 8, true);
  out.set(text.encode("data"), 36);
  view.setUint32(40, bytes, true);
  return out;
}

// Browser decoders may divide positive 16-bit PCM by 32767 and negative
// PCM by 32768. That changes summation and can turn two exact half-scale
// signals into a false overload. Read matching-rate data without resampling.
async function decodeWindow(
  info: PcmInfo,
  content: Blob,
  job: RenderJob,
  context: OfflineAudioContext,
  message: string,
) {
  if (info.sampleRate !== sampleRate) {
    const part = new Blob([header(info, content.size), content, new Uint8Array(content.size & 1)]);
    const bytes = await job.wait(part.arrayBuffer(), message);
    return job.wait(context.decodeAudioData(bytes), message);
  }
  const view = new DataView(await job.wait(content.arrayBuffer(), message));
  if (view.byteLength !== content.size || view.byteLength % info.align) throw Error(message);
  const buffer = context.createBuffer(info.channels, view.byteLength / info.align, sampleRate);
  for (let c = 0; c < info.channels; c++) {
    const channel = buffer.getChannelData(c);
    let pos = c * info.bytes;
    for (let i = 0; i < channel.length; i++, pos += info.align) {
      const value = pcmSample(view, pos, info.bytes, info.format === 3);
      if (!Number.isFinite(value)) throw Error(message);
      channel[i] = value;
    }
  }
  return buffer;
}

/** A 4-second working window with one second of guard on each side.
 * Whole-second origins line up both clocks, even when converting 44.1 kHz.
 * At 192 kHz, stereo float uses at most 9,216,000 source bytes per read. */
export async function pcmReader(
  file: Blob,
  label: string,
  job: RenderJob,
  context: OfflineAudioContext,
): Promise<SoundReader | undefined> {
  const message = label + "的 WAV 片段无法解码，请检查文件或使用桌面版。";
  const info = await job.wait(wavInfo(file), message);
  if (!info || info.channels > 2 || info.sampleRate < 8000 || info.sampleRate > 192_000) return;
  let cached: DecodedWindow | undefined;
  let cachedBase = -1;
  return async (at) => {
    const base = Math.floor(at / (sampleRate * 4)) * 4;
    if (cached && cachedBase === base) return at < cached.end ? cached : null;
    const origin = Math.max(0, base - 1);
    const from = origin * info.sampleRate;
    const to = Math.min(info.frames, (base + 5) * info.sampleRate);
    if (from >= to) return null;
    const content = file.slice(info.start + from * info.align, info.start + to * info.align);
    const buffer = await decodeWindow(info, content, job, context, message);
    if (buffer.sampleRate !== sampleRate || !buffer.length || buffer.numberOfChannels !== info.channels)
      throw new Error(message);
    const start = origin * sampleRate;
    const end = Math.min((base + 4) * sampleRate, start + buffer.length);
    cached = { start, buffer, end };
    cachedBase = base;
    return at < end ? cached : null;
  };
}
