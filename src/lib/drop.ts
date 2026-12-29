import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { isTauriEnv, probePaths, errorMessage } from "./api";
import { importBrowserFiles, observeBrowserMedia } from "./browserMedia";

export async function dropOnShot(shotId: string, paths: string[]) {
  const state = useWorkbenchStore.getState();
  if (state.busyLabel || !paths.length) return;
  const audio = paths.filter((path) => /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(path));
  if (
    (audio.length && audio.length !== paths.length) ||
    (!audio.length &&
      paths.some((path) => !/\.(mp4|mov|mkv|webm|m4v|avi|png|jpe?g|webp|bmp)$/i.test(path)))
  ) {
    state.showToast("error", "请分批拖入画面或配音，每批只放同类素材。");
    return;
  }
  state.setBusy(`正在读取 ${paths.length} 个本地文件…`);
  try {
    const assets = await probePaths(paths);
    const current = useWorkbenchStore.getState().project;
    if (
      current.id !== state.project.id ||
      !current.episodes
        .find((ep) => ep.id === current.active_episode_id)
        ?.scenes.some((sc) => sc.shots.some((s) => s.id === shotId))
    ) {
      state.showToast("info", "目标镜头已切换，未添加素材。");
      return;
    }
    const slot = audio.length ? "voice" : "picture";
    state.attachAssetsToShot(shotId, slot, assets);
    state.selectShot(shotId);
    state.showToast(
      "success",
      `已添加 ${assets.length} 个${audio.length ? "配音" : "画面"}版本，可撤销`,
    );
  } catch (err) {
    state.showToast("error", errorMessage(err));
  } finally {
    state.setBusy(null);
  }
}

async function dropFiles(shotId: string, files: File[]) {
  const state = useWorkbenchStore.getState();
  if (state.busyLabel || !files.length) return;
  const episode = state.project.episodes.find((ep) => ep.id === state.project.active_episode_id);
  if (!episode?.scenes.some((scene) => scene.shots.some((s) => s.id === shotId))) return;
  const busy = `正在读取 ${files.length} 个本地文件，按 Esc 取消…`;
  state.setBusy(busy);
  try {
    const assets = await importBrowserFiles(files);
    if (!assets.length) return;
    const current = useWorkbenchStore.getState();
    if (current.project !== state.project || current.busyLabel !== busy) {
      state.showToast("info", "工程已切换，未添加素材。");
      return;
    }
    const audio = assets[0].kind === "audio";
    state.attachAssetsToShot(shotId, audio ? "voice" : "picture", assets);
    state.selectShot(shotId);
    state.showToast("success", `已添加 ${assets.length} 个${audio ? "配音" : "画面"}版本，可撤销`);
  } catch (error) {
    state.showToast("error", errorMessage(error));
  } finally {
    if (useWorkbenchStore.getState().busyLabel === busy) state.setBusy(null);
  }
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
    if (!data || (!data.types.includes("Files") && !data.files.length)) return;
    // Prevent the browser navigating away from an unsaved project even if
    // a file lands outside a shot or while a modal is open. Internal pointer
    // reordering and ordinary text drags are deliberately left alone.
    e.preventDefault();
    const blocked =
      !enabled ||
      useWorkbenchStore.getState().busyLabel ||
      document.querySelector(
        'dialog[open]:not([data-workbench-drawer]), [role="dialog"]:not([data-workbench-drawer]), [role="alertdialog"], [role="menu"]',
      );
    const node =
      !blocked && e.target instanceof Element && !e.target.closest("[inert]")
        ? e.target.closest<HTMLElement>("[data-shot-drop]")
        : null;
    const id = node?.dataset.shotDrop;
    if (e.type !== "drop") {
      data.dropEffect = id ? "copy" : "none";
      setTarget(id ? node : null);
      return;
    }
    clear();
    if (!id) return;
    // The DataTransfer is protected again as soon as this handler returns.
    // Snapshot its File objects synchronously, never read URLs or paths.
    const items = Array.from(data.items).filter((item) => item.kind === "file");
    if (items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
      useWorkbenchStore.getState().showToast("error", "请拖入文件，文件夹可在桌面版中批量导入。");
      return;
    }
    const files = Array.from(data.files);
    if (!files.length || (items.length && items.length !== files.length)) {
      useWorkbenchStore.getState().showToast("error", "无法读取全部文件，请重新选择本地素材。");
      return;
    }
    void dropFiles(id, files);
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
      if (!active || document.querySelector("dialog[open]")) return;
      target?.classList.remove("drop-target");
      target = null;
      if (payload.type === "leave") return;
      const { x, y } = payload.position;
      target =
        document
          .elementFromPoint(x / devicePixelRatio, y / devicePixelRatio)
          ?.closest<HTMLElement>("[data-shot-drop]") ?? null;
      if (payload.type === "drop") {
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
