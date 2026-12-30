import { invoke } from "@tauri-apps/api/core";
import { useMemo, useSyncExternalStore, type SyntheticEvent } from "react";
import type { Asset } from "../types/vedia";
import { isTauriEnv, toPlayableUrl } from "./api";
import { uid } from "./time";
import { cacheBrowserPreview, getBrowserBlob, getBrowserPreview } from "./browserMedia";

export interface PreviewCacheStatus {
  files: number;
  bytes: number;
  limit_bytes: number;
  limit_files: number;
}

interface ProxyResult {
  source_path: string;
  preview_path: string;
  reused: boolean;
  bytes: number;
}

export type PreviewStatus = "original" | "preparing" | "proxy" | "error";
interface View {
  url: string | null;
  status: PreviewStatus;
  message: string;
}

type MediaEvent = SyntheticEvent<HTMLMediaElement | HTMLImageElement>;

// Two monitors can be showing the same clip. Share its job and successful
// URL, without retaining old projects or carrying a proxy across a relink.
let players = new WeakMap<Asset, ReturnType<typeof createPlayer>>();
const resetPlayers = new Set<() => void>();

export async function previewCacheStatus(): Promise<PreviewCacheStatus | null> {
  return isTauriEnv() ? invoke<PreviewCacheStatus>("preview_cache_status_cmd") : null;
}

export async function clearPreviewCache(): Promise<PreviewCacheStatus | null> {
  if (!isTauriEnv()) return null;
  const result = await invoke<PreviewCacheStatus>("clear_preview_cache_cmd");
  players = new WeakMap();
  for (const reset of resetPlayers) reset();
  return result;
}

function failureMessage(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  switch (code) {
    case "file_not_found":
      return "找不到原片，请在素材管理中重新连接。";
    case "preview_failed":
      // Only surface known application guidance, never FFmpeg diagnostics,
      // which can contain local paths and long decoder logs.
      if (
        error &&
        typeof error === "object" &&
        "message" in error &&
        error.message === "原片尚未复制完整，请核对文件后重试。"
      )
        return error.message;
      return "无法生成轻量预览，请检查原片后重试。";
    case "preview_cache":
      return "无法写入预览缓存，请检查磁盘空间和访问权限。";
    case "preview_large":
      return "这段视频超出预览缓存容量，请使用原片播放。";
    case "preview_busy":
      return "正在处理其他预览任务，请稍后重试。";
    case "preview_changed":
      return "原片有变动，请重新生成轻量预览。";
    case "ffmpeg_missing":
    case "ffprobe_missing":
      return "找不到预览工具，请检查桌面版安装。";
    default:
      return "无法生成轻量预览，请检查原片后重试。";
  }
}

const compatibleNote = "正在播放本地兼容预览，打包与导出使用原片。";
const proxyNote = "正在播放轻量预览，导出使用原片。";
const originalError = "原片无法播放，请重试轻量预览或重新连接素材。";

function createPlayer(asset: Asset | null | undefined, desktop: boolean) {
  const source = asset?.source_path ?? "";
  const original = toPlayableUrl(source);
  const canPrepare =
    desktop &&
    asset?.kind === "video" &&
    /^(?:\/[^/]|[a-z]:[\\/])/i.test(source) &&
    /\.(mp4|mov|m4v|mkv|webm|avi)$/i.test(source);
  let manual = false;
  let refresh = false;
  let originalFailed = false;
  let job: string | null = null;
  const compatible = !desktop && getBrowserPreview(source);
  let view: View = compatible
    ? { url: compatible, status: "proxy", message: compatibleNote }
    : { url: original, status: "original", message: "" };
  let stopCheck: (() => void) | undefined;
  const listeners = new Set<() => void>();

  function show(next: View) {
    view = next;
    for (const notify of listeners) notify();
  }

  function cancel() {
    stopCheck?.();
    stopCheck = undefined;
    const jobId = job;
    job = null;
    if (jobId && isTauriEnv()) {
      void invoke("cancel_preview_proxy_cmd", { jobId }).catch(() => {});
    }
  }

  function returnToOriginal() {
    if (!listeners.size) return;
    cancel();
    manual = true;
    if (view.url !== original) originalFailed = false;
    show(
      originalFailed
        ? { url: original, status: "error", message: originalError }
        : { url: original, status: "original", message: "" },
    );
  }

  async function prepare() {
    if (!listeners.size || !canPrepare || !isTauriEnv() || job || view.status === "proxy") return;
    const jobId = uid();
    job = jobId;
    show({ ...view, status: "preparing", message: "正在生成轻量预览…" });
    try {
      const result = await invoke<ProxyResult>("prepare_preview_proxy_cmd", {
        path: source,
        jobId,
        refresh,
      });
      // Cancellation is best effort. Even an already completed native job
      // must not switch a new take or undo an explicit return to the original.
      if (job !== jobId) return;
      const url = toPlayableUrl(result.preview_path);
      if (result.source_path !== source || !url || url === original) throw Error();
      job = null;
      refresh = false;
      manual = true;
      show({ url, status: "proxy", message: proxyNote });
    } catch (error) {
      if (job !== jobId) return;
      job = null;
      manual = true;
      show({ ...view, status: "error", message: failureMessage(error) });
    }
  }

  function onError(event?: MediaEvent) {
    if (!listeners.size || job || view.status === "error") return;
    const el = event?.currentTarget;
    if (el) {
      // WebKit may dispatch an abort for the old URL after a seek or cut.
      if (el instanceof HTMLMediaElement && el.error?.code === 1) return;
      if (el.getAttribute("src") !== view.url || (el.currentSrc && el.currentSrc !== el.src)) return;
    }
    if (view.status === "proxy") {
      if (!desktop) {
        show({ url: null, status: "error", message: "兼容预览无法播放，请在桌面版重新连接原片。" });
        return;
      }
      refresh = true;
      show({ ...view, status: "error", message: "轻量预览无法播放，请重新生成或切回原片。" });
      return;
    }
    originalFailed = true;
    if (canPrepare && !manual) {
      void prepare();
      return;
    }
    const message = canPrepare
      ? originalError
      : asset?.kind === "image"
        ? "图片无法显示，请检查文件或重新连接素材。"
        : !desktop && asset?.kind === "video"
          ? "浏览器无法播放这段视频，请在桌面版生成轻量预览。"
          : "无法播放，请检查文件或重新连接素材。";
    show({ ...view, status: "error", message });
  }

  function reset() {
    if (asset) players.set(asset, player);
    if (job || view.url !== original) returnToOriginal();
  }

  // Packages and drafts store original bytes, never a private browser
  // preview. Rebuild one only when a mounted player actually stalls, not
  // for every unused take in a newly opened production.
  function checkPlayback() {
    if (
      desktop ||
      view.status !== "original" ||
      asset?.kind !== "video" ||
      !asset.has_audio ||
      !original
    )
      return;
    const file = getBrowserBlob(source);
    if (!file || file.size > 32 * 1024 * 1024 || !("audioTracks" in HTMLMediaElement.prototype)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      if (signal.aborted || view.status !== "original") return;
      const camera = Array.from(document.querySelectorAll("video")).find(
        (el) =>
          el.getAttribute("src") === original &&
          el.readyState === 0 &&
          !el.error &&
          el.videoWidth &&
          el.videoHeight,
      );
      if (!camera) return;
      const cached = getBrowserPreview(source);
      if (cached) return show({ url: cached, status: "proxy", message: compatibleNote });
      const { videoWidth, videoHeight } = camera;
      show({ url: null, status: "preparing", message: "正在生成兼容预览…" });
      try {
        const { cameraPreview } = await import("./browserCameraPreview");
        const { blob } = await cameraPreview(file, asset.file_name, videoWidth, videoHeight, signal);
        if (signal.aborted) return;
        const url = cacheBrowserPreview(source, blob);
        if (!url) throw Error();
        show({ url, status: "proxy", message: compatibleNote });
      } catch {
        if (!signal.aborted)
          show({
            url: null,
            status: "error",
            message: "无法播放这段画面和同期声，请在桌面版生成轻量预览。",
          });
      }
    }, 1200);
    stopCheck = () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }

  function subscribe(notify: () => void) {
    listeners.add(notify);
    if (listeners.size === 1) checkPlayback();
    if (canPrepare) resetPlayers.add(reset);
    return () => {
      listeners.delete(notify);
      if (listeners.size) return;
      resetPlayers.delete(reset);
      cancel();
      if (view.status !== "proxy") {
        originalFailed = false;
        view = { url: original, status: "original", message: "" };
      }
    };
  }

  const player = {
    id: asset?.id,
    kind: asset?.kind,
    source,
    desktop,
    getSnapshot: () => view,
    subscribe,
    actions: { canPrepare, prepare, onError, useOriginal: returnToOriginal },
  };
  return player;
}

function currentPlayer(asset: Asset, desktop: boolean) {
  const current = players.get(asset);
  if (
    current &&
    current.id === asset.id &&
    current.source === asset.source_path &&
    current.kind === asset.kind &&
    current.desktop === desktop
  )
    return current;
}

function playerFor(asset: Asset | null | undefined, desktop: boolean) {
  if (!asset) return createPlayer(asset, desktop);
  const current = currentPlayer(asset, desktop);
  if (current) return current;
  const player = createPlayer(asset, desktop);
  players.set(asset, player);
  return player;
}

/** Passive trims and skimmers may reuse a proxy without starting a job. */
export function getPreviewUrl(asset: Asset | null | undefined): string | null {
  const view = asset && currentPlayer(asset, isTauriEnv())?.getSnapshot();
  if (view?.status === "proxy") return view.url;
  return (asset && getBrowserPreview(asset.source_path)) ?? toPlayableUrl(asset?.source_path);
}

/** Keep disposable playback state out of the v2 document and undo history. */
export function usePreviewMedia(asset: Asset | null | undefined) {
  const desktop = isTauriEnv();
  const player = useMemo(
    () => playerFor(asset, desktop),
    [asset, asset?.id, asset?.source_path, asset?.kind, desktop],
  );
  const view = useSyncExternalStore(player.subscribe, player.getSnapshot, player.getSnapshot);
  return { ...view, ...player.actions };
}
