import type { Project } from "../types/vedia";
import type { BrowserRenderRange } from "./browserRenderPlan";

export interface MixReport {
  left: number;
  right: number;
  peakUs: number;
  firstOverUs: number | null;
  overSamples: number;
  samples: number;
  sampleRate: number;
}

// Pre-encoding sample peaks in linear full scale. Count a stereo frame once,
// even when both sides exceed unity. These are neither true peaks nor LUFS.
export function measureMix(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  { startUs, endUs }: BrowserRenderRange,
): MixReport {
  if (
    !left.length ||
    left.length !== right.length ||
    !Number.isSafeInteger(sampleRate) ||
    sampleRate < 1
  )
    throw Error("混音采样不完整。");
  const origin = Math.round((startUs * sampleRate) / 1e6);
  const at = (i: number) =>
    Math.max(startUs, Math.min(endUs - 1, Math.round(((origin + i) * 1e6) / sampleRate)));
  let l = 0,
    r = 0,
    peakIndex = 0,
    overSamples = 0,
    first = -1;
  for (let i = 0; i < left.length; i++) {
    const a = Math.abs(left[i]),
      b = Math.abs(right[i]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw Error("声音里有无效采样，请检查原件。");
    if (Math.max(a, b) > Math.max(l, r)) peakIndex = i;
    if (a > l) l = a;
    if (b > r) r = b;
    if (a > 1 || b > 1) {
      if (first === -1) first = i;
      overSamples++;
    }
  }
  return {
    left: l,
    right: r,
    peakUs: l === 0 && r === 0 ? startUs : at(peakIndex),
    firstOverUs: first < 0 ? null : at(first),
    overSamples,
    samples: left.length,
    sampleRate,
  };
}

export function peakLabel(value: number) {
  if (!value) return "−∞";
  const db = 20 * Math.log10(value);
  if (value > 1 && db < 0.05) return "< +0.1";
  if (value < 1 && db > -0.05) return "> −0.1";
  if (db < -120) return "< −120";
  return (db > 0 ? "+" : "") + db.toFixed(1).replace("-", "−");
}

export async function analyzeBrowserMix(
  project: Project,
  range: BrowserRenderRange,
  signal: AbortSignal,
  onProgress?: (percent: number) => void,
) {
  const [{ RenderJob }, { mix }, { buildRenderTimeline, sampleRate }, { projectBlob }] =
    await Promise.all([
      import("./browserRenderJob"),
      import("./browserRenderAudio"),
      import("./browserRenderPlan"),
      import("./projectMedia"),
    ]);
  const job = new RenderJob({ signal, onProgress: (n) => onProgress?.(Math.min(99, n * 5)) });
  try {
    if (typeof OfflineAudioContext === "undefined") throw Error("此浏览器无法离线解码音频。");
    const timeline = buildRenderTimeline(project, range, 1280, "audio");
    if (!timeline.sounds.length) throw Error("这个范围没有可听的声音，请检查静音和选段。");
    await job.prepare(timeline, projectBlob);
    const { left, right } = await mix(timeline, job);
    job.check();
    const report = measureMix(left, right, sampleRate, range);
    onProgress?.(100);
    job.check();
    return report;
  } finally {
    job.release();
  }
}
