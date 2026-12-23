import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { isTauriEnv, probePaths, errorMessage } from "./api";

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

export function useShotDrop(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !isTauriEnv()) return;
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
