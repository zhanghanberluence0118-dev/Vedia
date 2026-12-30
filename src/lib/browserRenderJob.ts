import type { Asset } from "../types/vedia";
import { cameraCoverage, type RequiredMedia } from "./browserCameraCoverage";
import { mediaSource } from "./browserMediaProbe";
import {
  sampleRate,
  type BrowserRenderMaxEdge,
  type BrowserRenderRange,
  type RenderTimeline,
} from "./browserRenderPlan";

export interface BrowserRenderOptions {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
  range?: BrowserRenderRange;
  format?: "webm" | "mp4";
  maxEdge?: BrowserRenderMaxEdge;
}

export type BrowserRenderResolver = (path: string) => Blob | undefined | Promise<Blob | undefined>;

const MiB = 1024 * 1024;
export const maxEncodedBytes = 96 * MiB;

export function copyDescription(data: AllowSharedBufferSource) {
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  return bytes.slice();
}

/** No global encoders, object URLs or progress. A cancelled operation may
 * still receive a late decoder callback, which belongs only to that job. */
export class RenderJob {
  private failure?: Error;
  private failed = new AbortController();
  private bytes = 0;
  private progress = -1;
  private nextYield = 0;
  private files = new Map<string, Blob>();
  private partial = new Map<string, number>();
  constructor(private options: BrowserRenderOptions) {
    this.check();
  }

  fail(message: string) {
    this.failure ??= new Error(message);
    this.failed.abort();
  }

  check() {
    if (this.options.signal?.aborted) throw new DOMException("已取消审片导出。", "AbortError");
    if (this.failure) throw this.failure;
  }

  async step(percent: number) {
    this.check();
    const next = Math.floor(percent);
    if (next > this.progress) {
      this.progress = next;
      this.options.onProgress?.(next);
      this.check();
    }
    // Image sequences and short encodes can otherwise monopolize microtasks.
    if (performance.now() >= this.nextYield) {
      await new Promise<void>((done) => setTimeout(done, 0));
      this.nextYield = performance.now() + 14;
      this.check();
    }
  }

  async wait<T>(promise: Promise<T>, message: string, timeout = 20_000): Promise<T> {
    const signal = this.options.signal;
    const failure = this.failed.signal;
    try {
      const result = await new Promise<T>((resolve, reject) => {
        const stop = () => {
          cleanup();
          reject(new Error(message));
        };
        const timer = setTimeout(stop, timeout);
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", stop);
          failure.removeEventListener("abort", stop);
        };
        signal?.addEventListener("abort", stop, { once: true });
        failure.addEventListener("abort", stop, { once: true });
        promise.then((value) => {
          cleanup();
          resolve(value);
        }, stop);
        if (signal?.aborted || failure.aborted) stop();
      });
      this.check();
      return result;
    } catch {
      this.check();
      throw new Error(message);
    }
  }

  // Do not flush mid-stream: that would restart codec priming or insert
  // extra packets. Bound queued frames even when encoding is slower than JS.
  async ready(encoder: VideoEncoder | AudioEncoder) {
    this.check();
    if (encoder.encodeQueueSize < 6) return;
    let cleanup = () => {};
    try {
      await this.wait(
        new Promise<void>((done) => {
          const resume = () => {
            if (encoder.encodeQueueSize < 4) done();
          };
          encoder.addEventListener("dequeue", resume);
          cleanup = () => encoder.removeEventListener("dequeue", resume);
          resume();
        }),
        "编码器长时间没有响应，请缩短选段后重试。",
      );
    } finally {
      cleanup();
    }
  }

  packet(chunk: EncodedVideoChunk | EncodedAudioChunk) {
    if (this.failure || this.options.signal?.aborted) return;
    this.bytes += chunk.byteLength;
    if (!chunk.byteLength || this.bytes > maxEncodedBytes) {
      this.fail("编码内容为空或超过 96 MiB，请缩短选段后重试。");
      return;
    }
    const bytes = new Uint8Array(chunk.byteLength);
    chunk.copyTo(bytes);
    return bytes;
  }

  // Resolve only from the caller's local registry. Never use an asset path
  // as an element URL. Recheck binary signatures before invoking a decoder.
  async prepare(timeline: RenderTimeline, resolve: BrowserRenderResolver) {
    const required = new Map<string, RequiredMedia & { asset: Asset }>();
    function need(asset: Asset) {
      let item = required.get(asset.source_path);
      if (!item) {
        item = { asset };
        required.set(asset.source_path, item);
      }
      return item;
    }
    for (const clip of timeline.pictures)
      if (clip.asset) {
        const item = need(clip.asset);
        const last = (clip.sourceFrame + clip.frames - 0.5) / timeline.plan.fps;
        item.picture = Math.max(item.picture ?? 0, Math.min(clip.sourceEndUs / 1e6, last) - 0.000001);
      }
    for (const cue of timeline.sounds) {
      const item = need(cue.asset);
      item.sound = Math.max(item.sound ?? 0, (cue.from + cue.samples) / sampleRate);
    }
    await this.prepareSources(required, resolve);
  }

  /** A still needs just one original. Its soundtrack and all other takes stay unopened. */
  async preparePicture(asset: Asset, resolve: BrowserRenderResolver, sample = 0) {
    if (asset.kind === "audio") throw new Error("当前素材没有画面。");
    await this.prepareSources(new Map([[asset.source_path, { asset, picture: sample }]]), resolve);
  }

  requiredAudioSamples(asset: Asset) {
    return this.partial.get(asset.source_path);
  }

  private async prepareSources(
    required: Map<string, RequiredMedia & { asset: Asset }>,
    resolve: BrowserRenderResolver,
  ) {
    for (const [path, need] of required) {
      const { asset } = need;
      this.check();
      const label = "「" + asset.file_name + "」";
      const file = await this.wait(
        Promise.resolve().then(() => resolve(path)),
        "无法读取" + label + "，请检查原文件。",
      );
      if (!(file instanceof Blob) || !file.size)
        throw new Error("缺少素材" + label + "，请重新连接原文件。");
      if (asset.kind === "image" && file.size > 32 * MiB)
        throw new Error(label + "超过 32 MiB，请使用较小的图片或桌面版。");
      const input =
        file instanceof File ? file : new File([file], asset.file_name, { type: file.type });
      const media = await this.wait(
        mediaSource(input, asset.kind),
        label + "的文件内容与素材类型不符，无法导出。",
      );
      if (need.sound != null && media.size > maxEncodedBytes && media.type !== "audio/wav")
        throw new Error(label + "含声音且超过 96 MiB，浏览器无法整段解码，请缩短原件或使用桌面版。");
      const coverage = await this.wait(
        cameraCoverage(media, need),
        label + "的文件头不可读，请重新连接原件。",
      );
      if (coverage === "missing")
        throw new Error(label + "尚未复制完整，所选位置缺少画面或声音。请重新复制原件，或缩短选段。");
      if (coverage !== "intact" && need.sound != null)
        this.partial.set(path, Math.round(need.sound * sampleRate));
      // Keep the native File or original Blob for random access where possible.
      this.files.set(
        path,
        coverage instanceof Blob ? coverage : media.type === file.type ? file : media,
      );
      await this.step((5 * this.files.size) / required.size);
    }
  }

  source(asset: Asset) {
    this.check();
    return this.files.get(asset.source_path)!;
  }

  release() {
    // Native decodeAudioData may settle after cancellation. That completion
    // must not retain references to the whole project's source media.
    this.files.clear();
    this.partial.clear();
  }
}
