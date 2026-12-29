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
    if (
      (old.project !== state.project || old.selectedShotId !== state.selectedShotId) &&
      cancelBrowserMediaImport()
    ) {
      state.showToast("info", "工程或镜头已切换，未添加素材。");
    }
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

let active: AbortController | undefined;
export function cancelBrowserMediaImport() {
  if (!active || active.signal.aborted) return false;
  active.abort();
  return true;
}

// Create and open the input in the original user gesture, before awaiting a
// module import. A fresh input also lets the user choose the same file again.
function choose(mode: Mode, multiple: boolean, signal: AbortSignal) {
  return new Promise<File[]>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.accept = (mode === "video" ? [...formats.video, ...formats.image] : formats.audio)
      .map((s) => "." + s)
      .join(",");
    input.hidden = true;
    let fallback: number | undefined;
    function cleanup() {
      window.clearTimeout(fallback);
      signal.removeEventListener("abort", cancel);
      window.removeEventListener("focus", focus);
      input.removeEventListener("change", change);
      input.removeEventListener("cancel", cancel);
      input.remove();
    }
    function change() {
      const selected = Array.from(input.files ?? []);
      cleanup();
      resolve(multiple ? selected : selected.slice(0, 1));
    }
    function cancel() {
      cleanup();
      resolve([]);
    }
    function focus() {
      // Older WebKit returns focus without a cancel event. Give the actual
      // change event a turn to arrive before interpreting an empty FileList.
      window.clearTimeout(fallback);
      fallback = window.setTimeout(change, 1000);
    }
    signal.addEventListener("abort", cancel, { once: true });
    input.addEventListener("change", change);
    input.addEventListener("cancel", cancel);
    window.addEventListener("focus", focus);
    (document.activeElement?.closest("dialog[open]") ?? document.body).append(input);
    try {
      // WebKit can cancel showPicker() on a hidden input. A direct click
      // preserves the originating activation on both Safari and Chromium.
      if (navigator.userActivation?.isActive === false) throw new Error();
      input.click();
    } catch {
      cleanup();
      reject(new Error("无法打开文件选择器，请再次点按导入或将文件拖到镜头上。"));
    }
  });
}

function classify(batch: readonly File[], mode?: Mode): AssetKind[] {
  let audio: boolean | undefined;
  return batch.map((file) => {
    const ext = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? "";
    const kind = kinds.get(ext);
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

async function importMedia(
  select: (signal: AbortSignal) => Promise<readonly File[]>,
  mode?: Mode,
): Promise<Asset[]> {
  if (active) throw new Error("正在导入本地素材，按 Esc 可取消。");
  const controller = new AbortController();
  const { signal } = controller;
  active = controller;
  const pending: string[] = [];
  const reserve = (blob: Blob) => {
    if (signal.aborted) throw new DOMException("已取消", "AbortError");
    const url = registerBrowserBlob(blob);
    pending.push(url);
    return url;
  };
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    cancelBrowserMediaImport();
  }
  window.addEventListener("keydown", escape, true);
  try {
    const batch = await select(signal);
    if (!batch.length || signal.aborted) return [];
    const kinds = classify(batch, mode);
    const { probeBrowserAsset } = await import("./browserMediaProbe");
    const assets: Asset[] = [];
    for (const [i, file] of batch.entries()) {
      if (signal.aborted) return [];
      // Only one decoder and thumbnail canvas are needed, regardless of batch size.
      assets.push(await probeBrowserAsset(file, kinds[i], reserve, signal));
    }
    if (signal.aborted) return [];
    for (const url of pending) managed.add(url);
    pending.length = 0;
    // Existing callers attach the complete batch synchronously after await.
    // Reclaim candidates rejected by a relink check in the following task.
    for (const schedule of collectors) schedule();
    return assets;
  } catch (error) {
    if (signal.aborted) return [];
    throw error;
  } finally {
    releaseBrowserBlobs(pending);
    window.removeEventListener("keydown", escape, true);
    active = undefined;
  }
}

export function pickBrowserMedia(mode: Mode, multiple = true) {
  return importMedia((signal) => choose(mode, multiple, signal), mode);
}
export function importBrowserFiles(batch: readonly File[]) {
  return importMedia(async () => batch);
}
