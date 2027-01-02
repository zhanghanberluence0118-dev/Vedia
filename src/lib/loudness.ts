/** Integrated loudness (ITU-R BS.1770 / EBU R128) and linear gain compensation.
 * Browser offline preview and export share this path so desktop FFmpeg
 * loudnorm and the local mix land on the same target without clipping. */

export type LoudnessTarget = -14 | -16;

export const LOUDNESS_TARGETS: { id: LoudnessTarget; label: string }[] = [
  { id: -14, label: "−14 LUFS · 短视频平台" },
  { id: -16, label: "−16 LUFS · 对白为主" },
];

const ABSOLUTE_GATE = -70;
const RELATIVE_GATE = -10;
const BLOCK_SEC = 0.4;
const OVERLAP = 0.75;
const TRUE_PEAK_LIMIT = 0.841395; // −1.5 dBTP, matching FFmpeg loudnorm TP

export function resolveLoudnessTarget(value: unknown): LoudnessTarget | null {
  return value === -14 || value === -16 ? value : null;
}

function highShelf(sampleRate: number) {
  // BS.1770 K-weighting stage 1, bilinear transform of the analog prototype.
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0) / sampleRate);
  const Vh = 10 ** (G / 20);
  const Vb = Vh ** 0.4996667741545416;
  const a0 = 1 + K / Q + K * K;
  return {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
}

function highPass(sampleRate: number) {
  const f0 = 38.13547087602444;
  const Q = 0.5003270373238773;
  const K = Math.tan((Math.PI * f0) / sampleRate);
  const a0 = 1 + K / Q + K * K;
  return {
    b0: 1 / a0,
    b1: -2 / a0,
    b2: 1 / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
}

function filter(input: Float32Array, coeff: ReturnType<typeof highShelf>) {
  const out = new Float32Array(input.length);
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    const y = coeff.b0 * x + coeff.b1 * x1 + coeff.b2 * x2 - coeff.a1 * y1 - coeff.a2 * y2;
    out[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
  return out;
}

function kWeight(channel: Float32Array, sampleRate: number) {
  return filter(filter(channel, highShelf(sampleRate)), highPass(sampleRate));
}

function meanSquare(block: Float32Array, from: number, to: number) {
  let sum = 0;
  for (let i = from; i < to; i++) sum += block[i] * block[i];
  return sum / Math.max(1, to - from);
}

/** Integrated loudness in LUFS. Silence returns −∞. */
export function integratedLoudness(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): number {
  if (!left.length || left.length !== right.length || sampleRate < 1) return Number.NEGATIVE_INFINITY;
  const weightedL = kWeight(left, sampleRate);
  const weightedR = kWeight(right, sampleRate);
  const block = Math.max(1, Math.round(BLOCK_SEC * sampleRate));
  const hop = Math.max(1, Math.round(block * (1 - OVERLAP)));
  const blocks: number[] = [];
  for (let start = 0; start + block <= weightedL.length; start += hop) {
    const z =
      meanSquare(weightedL, start, start + block) + meanSquare(weightedR, start, start + block);
    blocks.push(z);
  }
  if (!blocks.length) {
    const z =
      meanSquare(weightedL, 0, weightedL.length) + meanSquare(weightedR, 0, weightedR.length);
    if (z <= 0) return Number.NEGATIVE_INFINITY;
    return -0.691 + 10 * Math.log10(z);
  }
  const gatedAbs = blocks.filter((z) => z > 0 && -0.691 + 10 * Math.log10(z) > ABSOLUTE_GATE);
  if (!gatedAbs.length) return Number.NEGATIVE_INFINITY;
  const meanAbs = gatedAbs.reduce((a, b) => a + b, 0) / gatedAbs.length;
  const relative = -0.691 + 10 * Math.log10(meanAbs) + RELATIVE_GATE;
  const gated = gatedAbs.filter((z) => -0.691 + 10 * Math.log10(z) > relative);
  if (!gated.length) return Number.NEGATIVE_INFINITY;
  const mean = gated.reduce((a, b) => a + b, 0) / gated.length;
  return -0.691 + 10 * Math.log10(mean);
}

export function peakAmplitude(left: Float32Array, right: Float32Array) {
  let peak = 0;
  for (let i = 0; i < left.length; i++) {
    const a = Math.abs(left[i]);
    const b = Math.abs(right[i]);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  return peak;
}

export interface LoudnessResult {
  measured: number;
  gain: number;
  limited: boolean;
}

/** Apply linear gain toward `target`, then keep peaks under −1.5 dBTP. */
export function applyLoudnessGain(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  target: LoudnessTarget,
): LoudnessResult {
  const measured = integratedLoudness(left, right, sampleRate);
  if (!Number.isFinite(measured)) return { measured, gain: 1, limited: false };
  let gain = 10 ** ((target - measured) / 20);
  const peak = peakAmplitude(left, right) * gain;
  let limited = false;
  if (peak > TRUE_PEAK_LIMIT) {
    gain *= TRUE_PEAK_LIMIT / peak;
    limited = true;
  }
  if (gain === 1) return { measured, gain, limited };
  for (let i = 0; i < left.length; i++) {
    left[i] *= gain;
    right[i] *= gain;
  }
  return { measured, gain, limited };
}

export function loudnessLabel(lufs: number) {
  if (!Number.isFinite(lufs)) return "−∞";
  return lufs.toFixed(1).replace("-", "−") + " LUFS";
}
