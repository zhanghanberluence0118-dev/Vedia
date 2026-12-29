import { useCallback, useLayoutEffect, useRef } from "react";
import { AudioLines, Gauge, LoaderCircle } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { usePreviewMedia } from "../lib/preview";
import type { Asset } from "../types/vedia";
import { LibraryThumbnail } from "./LibraryControls";
import "./sourceTools.css";

// Keep the source clock independent of the decoder. Replacing a file with its
// lightweight preview must preserve the last requested frame, including seeks
// issued before metadata arrives.
export function useSourceMedia(asset: Asset, initialUs: number, volume = 1) {
  const preview = usePreviewMedia(asset);
  const media = useRef<HTMLMediaElement | null>(null);
  const cursor = useRef(initialUs);
  const pending = useRef<number | null>(null);
  const frame = useRef(0);
  const attach = useCallback((node: HTMLMediaElement | null) => {
    media.current = node;
  }, []);
  const seek = useCallback((us: number) => {
    cursor.current = us;
    const el = media.current;
    // WebKit can silently drop a paused seek that overlaps another one.
    // Keep the newest destination separate from the playback clock, which
    // may advance before seeked if the user immediately presses play.
    pending.current = frame.current || (el?.paused && el.seeking) ? us : null;
    if (el?.readyState && pending.current === null) el.currentTime = us / 1e6;
  }, []);
  useLayoutEffect(() => {
    const el = media.current;
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, volume));
    if (preview.url) el.src = preview.url;
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      pending.current = null;
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [asset.kind, preview.url, volume]);
  const props = {
    ref: attach,
    preload: asset.kind === "video" && preview.url?.startsWith("blob:") ? "metadata" : "auto",
    onError: preview.onError,
    onLoadedMetadata: () => seek(cursor.current),
    onSeeked: () => {
      if (pending.current === null || frame.current) return;
      // Let WebKit finish presenting this frame before the next seek.
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (pending.current !== null) seek(pending.current);
      });
    },
  };
  const failed = !preview.url || preview.status === "error";
  const waiting = preview.status === "preparing";
  return {
    asset,
    preview,
    media,
    props,
    cursor,
    seek,
    failed,
    waiting,
    unavailable: failed || waiting,
  };
}

type Clip = ReturnType<typeof useSourceMedia>;

export function SourceMedia({ clip, muted = true }: { clip: Clip; muted?: boolean }) {
  const { asset, preview, props, unavailable, failed } = clip;
  return (
    <>
      {asset.kind === "image" ? (
        <img
          alt={asset.file_name}
          src={preview.url ?? undefined}
          onError={preview.onError}
          draggable={false}
        />
      ) : asset.kind === "video" ? (
        <video {...props} playsInline muted={muted} />
      ) : (
        <>
          <audio {...props} muted={muted} />
          <LibraryThumbnail
            url={toPlayableUrl(asset.thumbnail_path)}
            fallback={<AudioLines size={44} />}
          />
        </>
      )}
      {unavailable && (
        <div className="source-media-notice" role={failed ? "alert" : "status"}>
          {preview.message || "找不到素材，请在素材管理中重新连接。"}
        </div>
      )}
    </>
  );
}

export function PreviewChoice({ clip, prefix = "" }: { clip: Clip; prefix?: string }) {
  const { preview, waiting, failed } = clip;
  if (!preview.canPrepare) return null;
  const proxy = preview.status === "proxy";
  const action = waiting ? "取消生成" : proxy ? "切回原片" : failed ? "重试轻量预览" : "生成轻量预览";
  return (
    <div className="source-quality">
      <button
        className="lib-action"
        aria-label={prefix + action}
        title={action + " · " + (preview.message || "只更改本地播放画质，导出仍使用原片")}
        aria-pressed={proxy}
        onClick={waiting || proxy ? preview.useOriginal : () => void preview.prepare()}
      >
        {waiting ? <LoaderCircle size={15} className="animate-spin" /> : <Gauge size={15} />}
        <span>{waiting ? "取消生成" : failed ? "重试" : "轻量预览"}</span>
      </button>
      {failed && (
        <button className="lib-action" aria-label={prefix + "切回原片"} onClick={preview.useOriginal}>
          原片
        </button>
      )}
    </div>
  );
}
