import { invoke } from "@tauri-apps/api/core";
import { isTauriEnv, toPlayableUrl } from "./api";

const cache = new Map<string, number>();

export function clearLoudnessCache() {
  cache.clear();
}

export function cachedLoudness(assetId: string): number | undefined {
  return cache.get(assetId);
}

async function measureInBrowser(path: string): Promise<number | null> {
  const url = toPlayableUrl(path);
  if (!url) return null;
  try {
    const res = await fetch(url);
    const buf = await res.arrayBuffer();
    const ctx = new AudioContext();
    const audio = await ctx.decodeAudioData(buf.slice(0));
    await ctx.close();
    const channel = audio.getChannelData(0);
    if (!channel.length) return null;
    let sum = 0;
    const step = Math.max(1, Math.floor(channel.length / 48000));
    let count = 0;
    for (let i = 0; i < channel.length; i += step) {
      sum += channel[i] * channel[i];
      count++;
    }
    const rms = Math.sqrt(sum / Math.max(1, count));
    if (rms <= 1e-8) return -70;
    // Approximate integrated loudness from RMS for preview only.
    return 20 * Math.log10(rms) - 0.691;
  } catch {
    return null;
  }
}

export async function measureAssetLoudness(assetId: string, path: string): Promise<number | null> {
  const hit = cache.get(assetId);
  if (hit !== undefined) return hit;
  let value: number | null = null;
  if (isTauriEnv()) {
    try {
      value = await invoke<number>("measure_loudness_cmd", { path, assetId });
    } catch {
      value = await measureInBrowser(path);
    }
  } else {
    value = await measureInBrowser(path);
  }
  if (value != null && Number.isFinite(value)) {
    cache.set(assetId, value);
    return value;
  }
  return null;
}
