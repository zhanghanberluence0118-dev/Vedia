import { chooseLocalFiles } from "./localFile";
import type { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, AssetKind, Project } from "../types/vedia";

type Mode = "video" | "audio";
const formats: Record<AssetKind, string[]> = {
  video: ["mp4", "mov", "m4v", "webm", "mkv", "avi"],
  image: ["png", "jpg", "jpeg", "webp", "bmp"],
  audio: ["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus"],
};
const kinds = new Map(
  Object.entries(formats).flatMap(([kind, ext]) => ext.map((s) => [s, kind as AssetKind] as const)),
);

export function localMediaKind(name: string) {
  return kinds.get(/\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "");
}

// Only revoke URLs we created. Sample clips, other tabs and export downloads
// use their own URL lifetimes, even when the underlying bytes are identical.
const files = new Map<string, Blob>();
const managed = new Set<string>();

export function getBrowserBlob(url: string) {
  return files.get(url);
}
export function registerBrowserBlob(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  files.set(url, blob);
  return url;
}
export function releaseBrowserBlobs(urls: Iterable<string>) {
  for (const url of urls) {
    if (!files.delete(url)) continue;
    managed.delete(url);
    URL.revokeObjectURL(url);
  }
}

const collectors = new Set<() => void>();
function visit(project: Project, urls: Set<string>) {
  for (const asset of project.assets) {
    if (files.has(asset.source_path)) urls.add(asset.source_path);
    if (asset.thumbnail_path && files.has(asset.thumbnail_path)) urls.add(asset.thumbnail_path);
  }
}

// A project owns its entire media bin. This covers all episodes, inactive
// takes, saved cuts and music, including assets awaiting reattachment. Shared
// asset arrays are scanned once, and never on playback-clock updates.
export function observeBrowserMedia(store: typeof useWorkbenchStore) {
  let timer: number | undefined;
  const collect = () => {
    timer = undefined;
    if (!managed.size) return;
    const state = store.getState();
    const retained = new Set<string>();
    const seen = new Set<Asset[]>();
    function keep(project: Project) {
      if (seen.has(project.assets)) return;
      seen.add(project.assets);
      visit(project, retained);
    }
    keep(state.project);
    for (const edit of state.undoStack) keep(edit.project);
    for (const edit of state.redoStack) keep(edit.project);
    if (state.toast?.undoProject) keep(state.toast.undoProject);
    const expired = Array.from(managed).filter((url) => !retained.has(url));
    releaseBrowserBlobs(expired);
  };
  const schedule = () => {
    if (timer === undefined && managed.size) timer = window.setTimeout(collect, 0);
  };
  if (files.size) visit(store.getState().project, managed);
  collectors.add(schedule);
  const unsubscribe = store.subscribe((state, old) => {
    // A shot import with an owner watches its own busy token and gives a
    // context-specific notice. Standalone pickers still need this guard.
    if (
      !active?.owned &&
      (old.project !== state.project ||
        old.undoStack !== state.undoStack ||
        old.selectedShotId !== state.selectedShotId) &&
      cancelBrowserMediaImport()
    )
      state.showToast("info", "工程或镜头已切换，未添加素材。");
    if (!files.size) return;
    // A restore can register many blobs asynchronously. Manage them only
    // after loadProject accepts them, never while they are still being staged.
    if (state.project.assets !== old.project.assets) visit(state.project, managed);
    if (
      state.undoStack !== old.undoStack ||
      state.redoStack !== old.redoStack ||
      state.project.assets !== old.project.assets ||
      state.toast?.undoProject !== old.toast?.undoProject
    )
      schedule();
  });
  return () => {
    unsubscribe();
    collectors.delete(schedule);
    window.clearTimeout(timer);
  };
}

interface ImportOptions {
  signal: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

let active: { controller: AbortController; owned: boolean } | undefined;
export function cancelBrowserMediaImport() {
  if (!active || active.controller.signal.aborted) return false;
  active.controller.abort();
  return true;
}

export function browserMediaAccept(kind?: AssetKind) {
  return (kind ? formats[kind] : Object.values(formats).flat()).map((s) => "." + s).join(",");
}

function choose(mode: Mode, multiple: boolean, signal: AbortSignal) {
  const accept = (mode === "video" ? [...formats.video, ...formats.image] : formats.audio)
    .map((s) => "." + s)
    .join(",");
  return chooseLocalFiles(
    accept,
    multiple,
    signal,
    "无法打开文件选择器，请再次点按导入或将文件拖到镜头上。",
  );
}

function classify(batch: readonly File[], mode?: Mode): AssetKind[] {
  let audio: boolean | undefined;
  return batch.map((file) => {
    const kind = localMediaKind(file.name);
    if (!kind) throw new Error(`不支持「${file.name}」的格式，请选择本地视频、图片或音频文件。`);
    if (!file.size) throw new Error(`「${file.name}」是空文件，未导入本批素材。`);
    const sound = kind === "audio";
    if (audio !== undefined && audio !== sound)
      throw new Error("请分批拖入画面或配音，每批只放同类素材。");
    if (mode && (mode === "audio") !== sound)
      throw new Error(mode === "audio" ? "请选择音频文件。" : "请选择视频或图片。");
    audio = sound;
    return kind;
  });
}

// A File can point at a disk snapshot rather than owned bytes. While a later
// movie is being decoded, an earlier file might be removed or replaced.
// Read a single byte at handoff, with bounded concurrency and cancellation.
function stillReadable(file: File, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const reader = new FileReader();
    const stop = () => reader.abort();
    const timer = window.setTimeout(stop, 20_000);
    function finish() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      reader.onloadend = null;
      if (signal.aborted || (reader.result instanceof ArrayBuffer && reader.result.byteLength === 1))
        resolve();
      else reject(new Error("「" + file.name + "」已无法读取，请重新选择。本批未导入。"));
    }
    signal.addEventListener("abort", stop, { once: true });
    reader.onloadend = finish;
    try {
      reader.readAsArrayBuffer(file.slice(-1));
    } catch {
      finish();
    }
  });
}

async function importMedia(
  select: (signal: AbortSignal) => Promise<readonly File[]>,
  mode?: Mode,
  options?: ImportOptions,
): Promise<Asset[]> {
  if (options?.signal.aborted) return [];
  if (active) throw new Error("正在导入本地素材，按 Esc 可取消。");
  const controller = new AbortController();
  const { signal } = controller;
  const job = { controller, owned: !!options };
  active = job;
  const pending: string[] = [];
  const reserve = (blob: Blob) => {
    if (signal.aborted) throw new DOMException("已取消", "AbortError");
    const url = registerBrowserBlob(blob);
    pending.push(url);
    return url;
  };
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    controller.abort();
  }
  function release() {
    if (active === job) active = undefined;
    releaseBrowserBlobs(pending);
    pending.length = 0;
    options?.signal.removeEventListener("abort", stop);
    window.removeEventListener("keydown", escape, true);
    window.removeEventListener("pagehide", stop);
  }
  const stop = () => controller.abort();
  signal.addEventListener("abort", release, { once: true });
  options?.signal.addEventListener("abort", stop, { once: true });
  if (!options) window.addEventListener("keydown", escape, true);
  window.addEventListener("pagehide", stop);
  try {
    const batch = await select(signal);
    if (!batch.length || signal.aborted) return [];
    const kinds = classify(batch, mode);
    options?.onProgress?.(0, batch.length);
    const { probeBrowserAsset } = await import("./browserMediaProbe");
    const assets: Asset[] = [];
    for (const [i, file] of batch.entries()) {
      if (signal.aborted) return [];
      // Only one decoder and thumbnail canvas are needed, regardless of batch size.
      assets.push(await probeBrowserAsset(file, kinds[i], reserve, signal));
      if (!signal.aborted && i + 1 < batch.length) options?.onProgress?.(i + 1, batch.length);
    }
    for (let i = 0; i < batch.length && !signal.aborted; i += 8)
      await Promise.all(batch.slice(i, i + 8).map((file) => stillReadable(file, signal)));
    if (!signal.aborted) options?.onProgress?.(batch.length, batch.length);
    if (signal.aborted) return [];
    for (const url of pending) managed.add(url);
    pending.length = 0;
    // Existing callers attach the complete batch synchronously after await.
    // Reclaim candidates rejected by a relink check in the following task.
    for (const schedule of collectors) schedule();
    return assets;
  } catch (error) {
    if (signal.aborted) return [];
    controller.abort();
    throw error;
  } finally {
    release();
    signal.removeEventListener("abort", release);
  }
}

export function pickBrowserMedia(mode: Mode, multiple = true, options?: ImportOptions) {
  return importMedia((signal) => choose(mode, multiple, signal), mode, options);
}
export function importBrowserFiles(batch: readonly File[], options?: ImportOptions) {
  return importMedia(async () => batch, undefined, options);
}
