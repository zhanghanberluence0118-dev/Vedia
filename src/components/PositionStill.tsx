import { useLayoutEffect, useRef, useState } from "react";
import { Film, ImageOff } from "lucide-react";
import { getPreviewUrl } from "../lib/preview";
import { positionFrame, stillClock } from "../lib/still";
import type { AssembledShot } from "../types/vedia";
import { LibraryThumbnail } from "./LibraryControls";
import "../styles/positionStill.css";

// Coalesce pointer movement and key repeats into a single outstanding seek.
// Opening the jump sheet must never move or start the program player.
function PeekMovie({ url, sample }: { url: string; sample: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const request = useRef<() => void>();
  const target = useRef(sample);
  const [shown, show] = useState<number>();
  const [failure, fail] = useState<number>();
  const failed = failure === sample;

  useLayoutEffect(() => {
    target.current = sample;
    request.current?.();
  }, [sample]);

  useLayoutEffect(() => {
    const v = video.current;
    if (!v || failed) return;
    const media = v;
    show(undefined);
    let closed = false;
    let raf = 0;
    let seek = -1;
    let watchdog = 0;
    let retry = 0;
    function stop() {
      if (closed) return;
      closed = true;
      cancelAnimationFrame(raf);
      clearTimeout(start);
      clearTimeout(watchdog);
      clearTimeout(retry);
      request.current = undefined;
      media.onloadedmetadata =
        media.onloadeddata =
        media.onseeking =
        media.onseeked =
        media.onerror =
          null;
      if (media.hasAttribute("src")) {
        media.pause();
        media.removeAttribute("src");
        media.load();
      }
    }
    function broken() {
      stop();
      fail(target.current);
    }
    function read() {
      raf = 0;
      if (closed || media.readyState < 1) return;
      // Older WebKit can settle a seek without delivering another seeked
      // event. A single bounded check handles that case and stalls.
      clearTimeout(retry);
      if (media.seeking) {
        retry = window.setTimeout(schedule, 60);
        return;
      }
      const t = target.current;
      if (Number.isFinite(media.duration) && media.duration + 0.01 < t) return broken();
      if (seek !== t) {
        seek = t;
        try {
          media.currentTime = t;
        } catch {
          broken();
          return;
        }
        retry = window.setTimeout(schedule, 60);
        return;
      }
      if (media.readyState < 2 || !media.videoWidth || !media.videoHeight) {
        retry = window.setTimeout(schedule, 60);
        return;
      }
      clearTimeout(watchdog);
      fail(undefined);
      show(t);
    }
    function schedule() {
      if (!closed && !raf) raf = requestAnimationFrame(read);
    }
    function update() {
      clearTimeout(watchdog);
      watchdog = window.setTimeout(broken, 3500);
      schedule();
    }
    // Do not open all the videos crossed while scrubbing or typing a time.
    const start = window.setTimeout(() => {
      media.muted = true;
      media.onloadedmetadata = media.onloadeddata = media.onseeking = media.onseeked = schedule;
      media.onerror = broken;
      request.current = update;
      media.src = url;
      update();
    }, 55);
    return stop;
  }, [url, failed]);

  if (failed) return <ImageOff size={17} />;
  return (
    <video
      ref={video}
      aria-hidden
      tabIndex={-1}
      preload={url.startsWith("blob:") ? "metadata" : "auto"}
      data-position-preview={shown === undefined ? "pending" : shown === sample ? "ready" : "seeking"}
      playsInline
      disablePictureInPicture
      muted
    />
  );
}

export function PositionStill({
  shot,
  position,
  fps,
}: {
  shot: AssembledShot;
  position: number;
  fps: string;
}) {
  const asset = shot.picture_asset;
  const src = getPreviewUrl(asset);
  if (!asset || !shot.picture_take) return <Film size={18} />;
  const unavailable = <ImageOff size={17} />;
  if (!src) return unavailable;
  if (asset.kind === "image") return <LibraryThumbnail key={src} url={src} fallback={unavailable} />;
  if (asset.kind !== "video") return unavailable;
  try {
    const { sample } = positionFrame(shot, position, stillClock(fps));
    return <PeekMovie key={shot.shot_id + "\n" + src} url={src} sample={sample} />;
  } catch {
    return unavailable;
  }
}
