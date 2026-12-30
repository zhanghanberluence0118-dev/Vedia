// Decoding an entire music bed to float PCM can cost hundreds of MiB. Read
// bounded windows directly from PCM WAV. Other codecs use a low-rate offline
// decoder only for short clips, never a live device or microphone.
const BARS = 800;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_SECONDS = 120;
const RATE = 8000;

function tag(data: DataView, offset: number) {
  return String.fromCharCode(
    data.getUint8(offset),
    data.getUint8(offset + 1),
    data.getUint8(offset + 2),
    data.getUint8(offset + 3),
  );
}

export async function wavInfo(file: Blob) {
  const header = new DataView(await file.slice(0, 65536).arrayBuffer());
  if (header.byteLength < 44 || tag(header, 8) !== "WAVE") return;
  let channels = 0,
    sampleRate = 0,
    align = 0,
    bytes = 0,
    format = 0;
  for (let i = 12; i + 8 <= header.byteLength;) {
    const type = tag(header, i);
    const length = header.getUint32(i + 4, true);
    const start = i + 8;
    if (type === "fmt " && length >= 16 && start + length <= header.byteLength) {
      format = header.getUint16(start, true);
      if (format === 65534 && length >= 40) format = header.getUint16(start + 24, true);
      channels = header.getUint16(start + 2, true);
      sampleRate = header.getUint32(start + 4, true);
      align = header.getUint16(start + 12, true);
      bytes = header.getUint16(start + 14, true) / 8;
    }
    if (type === "data") {
      if (!channels || channels > 8 || !bytes || align !== channels * bytes) return;
      if (!(format === 1 && [1, 2, 3, 4].includes(bytes)) && !(format === 3 && bytes === 4)) return;
      const frames = Math.floor(Math.min(length, file.size - start) / align);
      if (frames > 0) return { start, frames, channels, align, bytes, format, sampleRate };
      return;
    }
    i = start + length + (length & 1);
  }
}

// Signed linear PCM. Use the same full-scale divisor for positive and
// negative values, including the most negative representable sample.
export function pcmSample(data: DataView, pos: number, width: number, float: boolean) {
  if (float) return data.getFloat32(pos, true);
  if (width === 1) return (data.getUint8(pos) - 128) / 128;
  if (width === 2) return data.getInt16(pos, true) / 32768;
  if (width === 3) return (data.getInt16(pos + 1, true) * 256 + data.getUint8(pos)) / 8388608;
  return data.getInt32(pos, true) / 2147483648;
}

async function wavPeaks(file: Blob, signal: AbortSignal) {
  const info = await wavInfo(file);
  if (!info) return;
  const { start, frames, align, bytes, format } = info;
  const peaks = new Float32Array(BARS);
  // Keep I/O bounded even for hour-long WAVs. Each bucket samples a window
  // centered on its own position in the file, including its final seconds.
  const chunks = frames * align > MAX_BYTES ? BARS : 1;
  const limit = Math.floor(MAX_BYTES / chunks / align);
  const scan = async (i: number) => {
    const first = Math.floor((frames * i) / chunks);
    const count = Math.floor((frames * (i + 1)) / chunks) - first;
    const size = Math.min(count, limit);
    const from = start + (first + Math.floor((count - size) / 2)) * align;
    const data = new DataView(await file.slice(from, from + size * align).arrayBuffer());
    if (signal.aborted) return;
    for (let f = 0; f < size; f++) {
      const slot = chunks === 1 ? Math.floor((f * BARS) / frames) : i;
      for (let channel = 0; channel < align; channel += bytes) {
        const value = Math.abs(pcmSample(data, f * align + channel, bytes, format === 3));
        if (value > peaks[slot]) peaks[slot] = Math.min(1, value);
      }
    }
  };
  for (let i = 0; i < chunks && !signal.aborted; i += 8) {
    await Promise.all(Array.from({ length: Math.min(8, chunks - i) }, (_, j) => scan(i + j)));
  }
  return peaks;
}

export async function waveform(
  file: Blob,
  seconds: number,
  signal: AbortSignal,
): Promise<Float32Array | undefined> {
  try {
    if (file.type === "audio/wav") {
      const peaks = await wavPeaks(file, signal);
      if (peaks) return peaks;
    }
    if (
      signal.aborted ||
      file.size > MAX_BYTES ||
      seconds > MAX_SECONDS ||
      typeof OfflineAudioContext === "undefined"
    )
      return;
    const bytes = await file.arrayBuffer();
    if (signal.aborted) return;
    const context = new OfflineAudioContext(1, 1, RATE);
    const audio = await context.decodeAudioData(bytes);
    if (signal.aborted) return;
    const peaks = new Float32Array(BARS);
    const stride = Math.max(1, Math.ceil(audio.length / (RATE * MAX_SECONDS)));
    for (let channel = 0; channel < Math.min(audio.numberOfChannels, 8); channel++) {
      const samples = audio.getChannelData(channel);
      for (let j = 0; j < samples.length; j += stride) {
        const slot = Math.floor((j * BARS) / samples.length);
        const value = Math.abs(samples[j]);
        if (value > peaks[slot]) peaks[slot] = Math.min(1, value);
      }
    }
    return peaks;
  } catch {
    // A supported audio file can still be playable with no waveform decoder.
    return;
  }
}
