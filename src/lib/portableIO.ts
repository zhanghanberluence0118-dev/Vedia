export interface PortableProgress {
  phase: "prepare" | "pack" | "unpack";
  /** Content bytes, excluding ZIP headers. Unknown during preparation. */
  loaded: number;
  total: number;
  filesDone: number;
  filesTotal: number;
  name: string;
}

export interface PortableOptions {
  signal?: AbortSignal;
  onProgress?: (progress: PortableProgress) => void;
}

export const MANIFEST = "project.vedia.json";
export const MAX_MANIFEST = 32 * 1024 * 1024;
export const MAX_ARCHIVE = 0xffff_fffe;
export const MAX_FILES = 0xfffe;
export const MAX_NAME = 512;

export function tooLarge(): never {
  throw new Error("便携工程包需小于 4 GiB，请拆分工程或移除不需要的素材后重试。");
}

export function badZip(reason: string): never {
  throw new Error("无法打开便携工程包，" + reason + "。");
}

export function checkManifestSize(size: number) {
  if (!size || size > MAX_MANIFEST) throw new Error("工程说明文件为空或超过 32 MiB。");
}

const aborted = () => new DOMException("已取消便携工程操作。", "AbortError");

/** One job per invocation. No global progress, URL ownership or mutable archive cache. */
export class PortableJob {
  private nextYield = 0;
  private nextReport = 0;
  private progress!: PortableProgress;

  constructor(private options: PortableOptions) {
    this.check();
  }

  check() {
    if (this.options.signal?.aborted) throw aborted();
  }

  private report() {
    this.check();
    this.options.onProgress?.({ ...this.progress });
    this.check();
  }

  start(phase: PortableProgress["phase"], total: number, filesTotal: number) {
    this.progress = { phase, total, filesTotal, loaded: 0, filesDone: 0, name: "" };
    this.nextReport = 0;
    this.report();
  }

  async advance(name: string, bytes: number, done: boolean) {
    const p = this.progress;
    p.name = name;
    p.loaded += bytes;
    if (done) p.filesDone++;
    const now = performance.now();
    if (now >= this.nextReport || p.filesDone === p.filesTotal || (done && p.filesTotal <= 24)) {
      this.nextReport = now + 40;
      this.report();
    }
    await this.checkpoint();
  }

  // Short Blob reads can all resolve in the microtask queue. Give paint,
  // input and cancellation a turn even with thousands of very small files.
  async checkpoint() {
    this.check();
    if (performance.now() < this.nextYield) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    this.check();
    this.nextYield = performance.now() + 16;
  }

  /** The resolver can be asynchronous or stalled. Ignore late completion on cancel. */
  wait<T>(promise: Promise<T>): Promise<T> {
    const { signal } = this.options;
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
      const cancel = () => reject(aborted());
      signal.addEventListener("abort", cancel, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", cancel);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", cancel);
          reject(error);
        },
      );
      if (signal.aborted) {
        signal.removeEventListener("abort", cancel);
        cancel();
      }
    });
  }

  async read(blob: Blob, start: number, length: number, name: string) {
    this.check();
    if (start < 0 || length < 0 || start + length > blob.size) badZip("文件偏移超出范围");
    try {
      const data = await this.wait(blob.slice(start, start + length).arrayBuffer());
      this.check();
      if (data.byteLength === length) return new Uint8Array(data);
    } catch {
      this.check();
    }
    throw new Error("无法完整读取「" + name + "」，请检查文件是否已移动或更改。");
  }
}
