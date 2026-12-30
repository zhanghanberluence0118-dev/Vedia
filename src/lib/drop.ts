import { dropDocument } from "./documentDrop";
import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { isTauriEnv, pickAndProbeMedia, probePaths, errorMessage } from "./api";
import {
  importBrowserFiles,
  localMediaKind,
  observeBrowserMedia,
  pickBrowserMedia,
} from "./browserMedia";

type Slot = "picture" | "voice";
type Source =
  | { kind: "music" }
  | { kind: "picker"; shotId: string; slot: Slot; selectAfter: boolean }
  | { kind: "browser"; shotId: string; files: File[] }
  | { kind: "native"; shotId: string; paths: string[]; slot: Slot };

const state = useWorkbenchStore.getState;

function importLabel(source: Source, count: number) {
  if (source.kind === "music") return "正在读取配乐…";
  if (source.kind !== "picker") return "正在读取 " + count + " 个本地文件…";
  if (source.slot === "voice") return "正在读取配音素材…";
  return source.selectAfter ? "正在读取画面…" : "正在读取画面素材…";
}

// A stable project ID can survive a reload. Every load, including an in-memory
// reopen of the very same object, also replaces both history stacks.
async function importMedia(source: Source): Promise<string | undefined> {
  const before = state();
  const music = source.kind === "music";
  const picked = source.kind === "picker";
  const select = !picked || source.selectAfter;
  const episode = before.project.episodes.find((ep) => ep.id === before.project.active_episode_id);
  if (before.busyLabel || !episode) return;
  if (
    !music &&
    ((!select && before.selectedShotId !== source.shotId) ||
      !episode.scenes.some((scene) => scene.shots.some((shot) => shot.id === source.shotId)))
  )
    return;

  const count =
    source.kind === "browser"
      ? source.files.length
      : source.kind === "native"
        ? source.paths.length
        : 0;
  const monitor = picked && select && source.slot === "picture";
  const label = importLabel(source, count);
  const controller = new AbortController();
  const { signal } = controller;
  const stopped = new Promise<null>((resolve) =>
    signal.addEventListener("abort", () => resolve(null), { once: true }),
  );
  const owns = () => state().busyAction?.cancel === cancel;
  let unsubscribe: () => void = () => {};
  function finish() {
    unsubscribe();
    window.removeEventListener("pagehide", cancel);
    window.removeEventListener("keydown", escape, true);
    if (owns()) before.setBusy(null);
  }
  function cancel() {
    controller.abort();
    finish();
  }
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  }
  let progress = -1;
  function onProgress(done: number, total: number) {
    if (total < 2 || signal.aborted || !owns()) return;
    const percent = Math.floor((done * 100) / total);
    if (percent === progress) return;
    progress = percent;
    before.setBusy(label, { cancel, percent });
  }
  function start() {
    const options = {
      signal,
      onProgress,
      onPreview(item: number, total: number, percent: number) {
        if (signal.aborted || !owns()) return;
        progress = -1;
        before.setBusy("正在生成兼容预览" + (total > 1 ? " · " + item + " / " + total : "") + "…", {
          cancel,
          percent,
        });
      },
    };
    if (source.kind === "browser") return importBrowserFiles(source.files, options);
    if (source.kind === "native") return probePaths(source.paths);
    const mode = !music && source.slot === "picture" ? "video" : "audio";
    // The browser picker must open in the original trusted gesture.
    return isTauriEnv() ? pickAndProbeMedia(mode) : pickBrowserMedia(mode, true, options);
  }

  before.setIsPlaying(false);
  before.setBusy(label, { cancel });
  unsubscribe = useWorkbenchStore.subscribe((current) => {
    if (!owns()) return cancel();
    if (
      current.project === before.project &&
      current.undoStack === before.undoStack &&
      (music || current.selectedShotId === before.selectedShotId)
    )
      return;
    cancel();
    before.showToast(
      "info",
      music
        ? "工程已变化，未添加配乐。"
        : monitor
          ? "目标镜头已变化，未添加画面。"
          : "工程或镜头已切换，未添加素材。",
    );
  });
  window.addEventListener("pagehide", cancel);
  window.addEventListener("keydown", escape, true);
  try {
    // A native probe may still finish after cancellation. Its late result and
    // finally block must not change a newer import, even one with the same label.
    const assets = await Promise.race([start(), stopped]);
    if (!assets || signal.aborted || !owns()) return;
    if ((music || picked) && !assets.length) return;
    const voice =
      source.kind === "browser" ? assets[0]?.kind === "audio" : music || source.slot === "voice";
    if (
      !assets.length ||
      (count && assets.length !== count) ||
      assets.some((asset) =>
        voice ? asset.kind !== "audio" : asset.kind !== "video" && asset.kind !== "image",
      )
    )
      throw new Error("未能读取同类的全部素材，本批未导入。");
    unsubscribe();
    if (music) {
      before.addBgmAssets(assets);
      const current = state().project.episodes.find((ep) => ep.id === episode.id);
      return current?.bgm_clips.slice(-1)[0]?.id;
    }
    const { shotId } = source;
    before.attachAssetsToShot(shotId, voice ? "voice" : "picture", assets);
    if (select) before.selectShot(shotId);
    if (!monitor)
      before.showToast(
        "success",
        "已添加 " + assets.length + " 个" + (voice ? "配音" : "画面") + "版本，可撤销",
      );
    return shotId;
  } catch (error) {
    if (!signal.aborted && owns()) before.showToast("error", errorMessage(error));
  } finally {
    finish();
  }
}

export async function importShotMedia(
  shotId: string,
  slot: Slot,
  selectAfter = false,
): Promise<boolean> {
  return !!(await importMedia({ kind: "picker", shotId, slot, selectAfter }));
}

export function importMusicMedia(): Promise<string | undefined> {
  return importMedia({ kind: "music" });
}

export async function dropOnShot(shotId: string, paths: string[]) {
  if (state().busyLabel || !paths.length) return;
  const kinds = paths.map(localMediaKind);
  const voice = kinds[0] === "audio";
  if (kinds.some((kind) => !kind || (kind === "audio") !== voice)) {
    state().showToast("error", "请分批拖入画面或配音，每批只放同类素材。");
    return;
  }
  await importMedia({ shotId, kind: "native", paths, slot: voice ? "voice" : "picture" });
}

function allowDrop(enabled: boolean) {
  return (
    enabled &&
    !state().busyLabel &&
    !document.querySelector(
      'dialog[open]:not([data-workbench-drawer]), [role="dialog"]:not([data-workbench-drawer]), [role="alertdialog"], [role="menu"]',
    )
  );
}

function dropTarget(element: Element | null) {
  return element && !element.closest("[inert]")
    ? element.closest<HTMLElement>("[data-shot-drop]")
    : null;
}

function watchBrowserDrops(enabled: boolean) {
  let target: HTMLElement | null = null;
  const setTarget = (next: HTMLElement | null) => {
    if (target === next) return;
    target?.classList.remove("drop-target");
    target = next;
    target?.classList.add("drop-target");
  };
  function clear() {
    setTarget(null);
  }
  function leave(e: DragEvent) {
    if (!(e.relatedTarget instanceof Node) || !target?.contains(e.relatedTarget)) clear();
  }
  function drag(e: DragEvent) {
    const data = e.dataTransfer;
    if (!data || (!Array.from(data.types).includes("Files") && !data.files.length)) return;
    // Prevent the browser navigating away from an unsaved project even if
    // a file lands outside a shot or while a modal is open. Internal pointer
    // reordering and ordinary text drags are deliberately left alone.
    e.preventDefault();
    const allowed = allowDrop(enabled);
    const node = allowed ? dropTarget(e.target instanceof Element ? e.target : null) : null;
    const id = node?.dataset.shotDrop;
    if (e.type !== "drop") {
      // During dragover some hosts expose only the MIME type. Permit
      // an application file over the whole editor until its name is readable.
      const possibleProject = Array.from(data.items ?? []).some(
        (item) => item.kind === "file" && (!item.type || item.type.startsWith("application/")),
      );
      data.dropEffect = id || (allowed && possibleProject) ? "copy" : "none";
      setTarget(id ? node : null);
      return;
    }
    clear();
    if (!allowed) return;
    // The DataTransfer is protected again as soon as this handler returns.
    // Snapshot its File objects synchronously, never read URLs or paths.
    try {
      const items = Array.from(data.items ?? []).filter((item) => item.kind === "file");
      if (items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
        state().showToast("error", "请拖入文件，文件夹可在桌面版中批量导入。");
        return;
      }
      const files = Array.from(data.files);
      if (!files.length || (items.length && items.length !== files.length)) throw new Error();
      if (dropDocument(files) || !id) return;
      void importMedia({ shotId: id, kind: "browser", files });
    } catch {
      state().showToast("error", "无法读取全部文件，请重新选择本地素材。");
    }
  }
  window.addEventListener("dragenter", drag, true);
  window.addEventListener("dragover", drag, true);
  window.addEventListener("drop", drag, true);
  window.addEventListener("dragleave", leave, true);
  window.addEventListener("dragend", clear, true);
  window.addEventListener("blur", clear);
  return () => {
    clear();
    window.removeEventListener("dragenter", drag, true);
    window.removeEventListener("dragover", drag, true);
    window.removeEventListener("drop", drag, true);
    window.removeEventListener("dragleave", leave, true);
    window.removeEventListener("dragend", clear, true);
    window.removeEventListener("blur", clear);
  };
}

export function useShotDrop(enabled: boolean) {
  // Keep history tracking alive while a busy indicator disables dropping.
  useEffect(() => {
    if (!isTauriEnv()) return observeBrowserMedia(useWorkbenchStore);
  }, []);
  useEffect(() => {
    if (!isTauriEnv()) return watchBrowserDrops(enabled);
    if (!enabled) return;
    let active = true;
    let target: HTMLElement | null = null;
    const subscription = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!active) return;
      target?.classList.remove("drop-target");
      target = null;
      if (payload.type === "leave" || !allowDrop(enabled)) return;
      const { x, y } = payload.position;
      target = dropTarget(document.elementFromPoint(x / devicePixelRatio, y / devicePixelRatio));
      if (payload.type === "drop") {
        if (dropDocument(payload.paths)) return;
        if (target?.dataset.shotDrop) void dropOnShot(target.dataset.shotDrop, payload.paths);
      } else target?.classList.add("drop-target");
    });
    return () => {
      active = false;
      target?.classList.remove("drop-target");
      void subscription.then((stop) => stop());
    };
  }, [enabled]);
}
