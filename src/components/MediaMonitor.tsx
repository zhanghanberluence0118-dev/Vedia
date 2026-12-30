import { useLayoutEffect, useRef, useState } from "react";
import { AudioLines, Film, ImageIcon, Maximize2, Pause, Play, Unlink, X } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { formatTimecode } from "../lib/time";
import { kinds } from "../lib/mediaManager";
import type { Asset } from "../types/vedia";
import { LibraryThumbnail } from "./LibraryControls";
import { Modal } from "./Modal";
import { useSourceMedia } from "./SourceMedia";

const glyphs = { video: Film, audio: AudioLines, image: ImageIcon };

export function dimensions(asset: Asset) {
  return [
    kinds[asset.kind],
    asset.width && asset.height ? asset.width + " × " + asset.height : null,
    formatTimecode(asset.duration_us),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function MediaCover({
  asset,
  original = false,
  offline = false,
}: {
  asset: Asset;
  original?: boolean;
  offline?: boolean;
}) {
  const Icon = offline ? Unlink : glyphs[asset.kind];
  const path =
    asset.kind === "image" && !offline && original ? asset.source_path : asset.thumbnail_path;
  return (
    <span className={"media-cover is-" + asset.kind}>
      <LibraryThumbnail
        url={toPlayableUrl(path)}
        fallback={<Icon size={17} strokeWidth={1.6} aria-hidden />}
      />
    </span>
  );
}

// Allocate only the decoder the editor asked to hear or see. Selecting another
// asset tears down its source synchronously through useSourceMedia.
function Playback({ asset }: { asset: Asset }) {
  const { props, media, unavailable, preview, seek, cursor } = useSourceMedia(asset, 0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [error, setError] = useState(false);
  const action = useRef<HTMLButtonElement>(null);
  function start() {
    const el = media.current;
    setError(false);
    if (!el || unavailable) return;
    void el.play().catch((e) => {
      if (e.name !== "AbortError" && media.current === el) setError(true);
    });
  }
  useLayoutEffect(() => {
    if (!document.activeElement?.closest("[role=listbox]"))
      action.current?.focus({ preventScroll: true });
    start();
  }, []);
  const events = {
    ...props,
    onTimeUpdate: () => {
      const el = media.current;
      if (!el || el.seeking) return;
      const t = Math.round(el.currentTime * 1e6);
      cursor.current = t;
      setTime(t);
    },
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
  };
  const toggle = () => (media.current?.paused ? start() : media.current?.pause());
  return (
    <>
      {asset.kind === "video" ? (
        <video {...events} playsInline onClick={toggle} />
      ) : (
        <>
          <audio {...events} />
          <MediaCover asset={asset} />
        </>
      )}
      {(unavailable || error) && (
        <p className="media-preview-note" role="status">
          {preview.message || "预览未开始，请再点一次播放。"}
        </p>
      )}
      <div className="media-player">
        <button
          ref={action}
          className="vd-icon"
          aria-label={playing ? "暂停素材" : "播放素材"}
          disabled={unavailable}
          onClick={toggle}
        >
          {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
        </button>
        <input
          type="range"
          aria-label="素材预览位置"
          min={0}
          max={asset.duration_us}
          step={1000}
          value={Math.min(time, asset.duration_us)}
          aria-valuetext={formatTimecode(time)}
          disabled={unavailable}
          onChange={(event) => {
            const t = Number(event.target.value);
            seek(t);
            setTime(t);
          }}
        />
        <span>{formatTimecode(time)}</span>
      </div>
    </>
  );
}

export function MediaMonitor({ asset, offline = false }: { asset: Asset; offline?: boolean }) {
  const [active, setActive] = useState(false);
  const image = asset.kind === "image";
  const title = image ? "查看原图" : asset.kind === "video" ? "预览视频" : "试听音频";
  return (
    <div
      className={"media-monitor is-" + asset.kind}
      role="group"
      aria-label={"素材预览 " + asset.file_name}
    >
      {offline ? (
        <div className="media-detached">
          <Unlink size={23} strokeWidth={1.4} />
          原片离线
        </div>
      ) : active && !image ? (
        <Playback asset={asset} />
      ) : (
        <>
          <button
            className="media-start"
            title={title}
            aria-label={title}
            onClick={() => setActive(true)}
          >
            <MediaCover asset={asset} original={!asset.thumbnail_path} />
            <span>{image ? <Maximize2 size={14} /> : <Play fill="currentColor" size={16} />}</span>
          </button>
          {active && image && (
            <Modal
              label="原图预览"
              className="media-image-view"
              close={() => setActive(false)}
              dismissOutside
            >
              <header>
                <span title={asset.file_name}>{asset.file_name}</span>
                <button className="vd-icon" aria-label="关闭原图" onClick={() => setActive(false)}>
                  <X size={16} />
                </button>
              </header>
              <MediaCover asset={asset} original />
            </Modal>
          )}
        </>
      )}
    </div>
  );
}
