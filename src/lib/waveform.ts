import { toPlayableUrl } from "./api";
import type { Asset } from "../types/vedia";

const MAX_CACHE = 32;
const peakCache = new Map<string, Uint8Array>();

function remember(key: string, peaks: Uint8Array) {
  if (peakCache.size >= MAX_CACHE) {
    const first = peakCache.keys().next().value;
    if (first) peakCache.delete(first);
  }
  peakCache.set(key, peaks);
}

export function clearWaveformCache() {
  peakCache.clear();
}

export function waveformCacheSize() {
  return peakCache.size;
}

async function loadPeaksFile(path: string): Promise<Uint8Array | null> {
  const url = toPlayableUrl(path);
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = (await res.json()) as { peaks?: number[] };
    if (!Array.isArray(json.peaks) || !json.peaks.length) return null;
    return Uint8Array.from(json.peaks.map((n) => Math.max(0, Math.min(255, n | 0))));
  } catch {
    return null;
  }
}

async function decodePeaks(path: string): Promise<Uint8Array | null> {
  const url = toPlayableUrl(path);
  if (!url) return null;
  try {
    const res = await fetch(url);
    const buf = await res.arrayBuffer();
    const ctx = new AudioContext();
    const audio = await ctx.decodeAudioData(buf.slice(0));
    await ctx.close();
    const channel = audio.getChannelData(0);
    const buckets = Math.min(2048, Math.max(1, channel.length));
    const peaks = new Uint8Array(buckets);
    for (let i = 0; i < buckets; i++) {
      const start = Math.floor((i * channel.length) / buckets);
      const end = Math.max(start + 1, Math.floor(((i + 1) * channel.length) / buckets));
      let peak = 0;
      for (let s = start; s < end && s < channel.length; s++) {
        peak = Math.max(peak, Math.abs(channel[s]));
      }
      peaks[i] = Math.round(Math.min(1, peak) * 255);
    }
    return peaks;
  } catch {
    return null;
  }
}

export async function loadWaveformPeaks(asset?: Asset | null): Promise<Uint8Array | null> {
  if (!asset) return null;
  const key = asset.peaks_path || asset.source_path;
  const cached = peakCache.get(key);
  if (cached) return cached;
  const peaks =
    (asset.peaks_path ? await loadPeaksFile(asset.peaks_path) : null) ??
    (await decodePeaks(asset.source_path));
  if (peaks) remember(key, peaks);
  return peaks;
}

export function drawWaveform(
  canvas: HTMLCanvasElement,
  peaks: Uint8Array,
  assetDurationUs: number,
  trimInUs: number,
  clipDurationUs: number,
  color: string,
) {
  const width = Math.max(1, Math.floor(canvas.clientWidth * (window.devicePixelRatio || 1)));
  const height = Math.max(1, Math.floor(canvas.clientHeight * (window.devicePixelRatio || 1)));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  if (!peaks.length || assetDurationUs <= 0 || clipDurationUs <= 0) return;
  ctx.fillStyle = color;
  const startRatio = Math.max(0, trimInUs / assetDurationUs);
  const endRatio = Math.min(1, (trimInUs + clipDurationUs) / assetDurationUs);
  const start = startRatio * (peaks.length - 1);
  const end = Math.max(start + 1, endRatio * (peaks.length - 1));
  const mid = height / 2;
  for (let x = 0; x < width; x++) {
    const t = start + ((end - start) * x) / width;
    const i = Math.min(peaks.length - 1, Math.max(0, Math.floor(t)));
    const amp = (peaks[i] / 255) * (height * 0.46);
    ctx.fillRect(x, mid - amp, 1, Math.max(1, amp * 2));
  }
}
