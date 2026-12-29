import { useLayoutEffect, useRef, type RefObject } from "react";
import { drawDecodedFrame, frameRetryMs, mountFrameDecoder } from "../lib/browserMediaFrame";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot as Shot } from "../types/vedia";

type Entry = { url: string; inUs: number };
const retries = [...frameRetryMs, 96, 160];
const maxSourcePixels = 1920 * 1080;
const maxFramePixels = 960 * 540;

// Keep the program player first on devices that advertise limited resources.
// Safari does not supply a memory hint. An absent hint isn't a low one.
function hasCapacity() {
  const { deviceMemory, hardwareConcurrency } = navigator as Navigator & { deviceMemory?: number };
  return (!deviceMemory || deviceMemory > 4) && (!hardwareConcurrency || hardwareConcurrency > 2);
}

// Decode one frame, then immediately release the temporary player. No audio,
// active playback, image encoding, project cache or extra URL is required.
function prepare(v: HTMLVideoElement, canvas: HTMLCanvasElement, entry: Entry, done: () => void) {
  const unmount = mountFrameDecoder(v);
  const limit = window.setTimeout(stop, 1200);
  let initialTimestamp: number | undefined;
  let wait = 0,
    closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(limit);
    clearTimeout(wait);
    v.onloadedmetadata = v.onloadeddata = v.onseeked = v.onerror = null;
    try {
      v.removeAttribute("src");
      v.load();
    } finally {
      unmount();
    }
  }
  function capture(attempt = 0) {
    clearTimeout(wait);
    if (closed) return;
    if (
      v.currentSrc !== entry.url ||
      v.seeking ||
      v.readyState < 2 ||
      Math.abs(v.currentTime - entry.inUs / 1e6) > 0.01
    ) {
      // A seek can settle without another seeked or loadeddata in WebKit.
      // The hard timeout still releases a stalled decoder.
      wait = window.setTimeout(capture, 80);
      return;
    }
    try {
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) return stop();
      if (drawDecodedFrame(v, context, entry.inUs, { requireFresh: true, initialTimestamp })) {
        stop();
        done();
      } else if (attempt < retries.length) {
        wait = window.setTimeout(() => capture(attempt + 1), retries[attempt]);
      } else stop();
    } catch {
      stop();
    }
  }
  function seek() {
    clearTimeout(wait);
    if (closed) return;
    v.onloadeddata = v.onseeked = () => capture();
    if (!entry.inUs) return capture();
    if (v.readyState >= 2) {
      try {
        const first = new VideoFrame(v);
        initialTimestamp = first.timestamp;
        first.close();
      } catch {
        // Chromium may not have a first picture at loadedmetadata yet.
      }
    }
    try {
      v.currentTime = entry.inUs / 1e6;
      wait = window.setTimeout(capture, 80);
    } catch {
      stop();
    }
  }
  v.preload = "metadata";
  v.muted = true;
  v.playsInline = true;
  v.onerror = stop;
  v.onloadedmetadata = () => {
    if (
      !v.videoWidth ||
      !v.videoHeight ||
      v.videoWidth * v.videoHeight > maxSourcePixels ||
      v.duration * 1e6 <= entry.inUs
    )
      return stop();
    const box = canvas.parentElement?.getBoundingClientRect();
    if (!box?.width || !box.height) return stop();
    const scale = Math.min(
      1,
      (box.width * window.devicePixelRatio) / v.videoWidth,
      (box.height * window.devicePixelRatio) / v.videoHeight,
      960 / Math.max(v.videoWidth, v.videoHeight),
      Math.sqrt(maxFramePixels / (v.videoWidth * v.videoHeight)),
    );
    const width = Math.max(1, Math.round(v.videoWidth * scale));
    const height = Math.max(1, Math.round(v.videoHeight * scale));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    // Prefer the original first picture's PTS. Chromium may require
    // a seek before it supplies any data, so never wait on it indefinitely.
    if (entry.inUs && v.readyState < 2) {
      v.onloadeddata = seek;
      wait = window.setTimeout(seek, 48);
    } else seek();
  };
  v.src = entry.url;
  return stop;
}

function canPreload(shot?: Shot) {
  const a = shot?.picture_asset;
  return a?.kind === "video" && !!a.width && !!a.height && a.width * a.height <= maxSourcePixels;
}

export function ProgramCutFrame({
  player,
  shot,
  url,
  next,
}: {
  player: RefObject<HTMLVideoElement>;
  shot: Shot;
  url: string;
  next?: Shot;
}) {
  const frame = useRef<HTMLCanvasElement>(null);
  const sampler = useRef<HTMLVideoElement>();
  const prepared = useRef<Entry>();
  const busy = useStore((s) => !!s.busyLabel || s.playbackRate !== 1);
  const inUs = shot.picture_take?.trim_in_us ?? 0;
  const nextIn = next?.picture_take?.trim_in_us ?? 0;
  const source = next?.picture_asset?.source_path;
  const upcoming =
    !busy &&
    source?.startsWith("blob:") &&
    source !== url &&
    hasCapacity() &&
    canPreload(shot) &&
    canPreload(next)
      ? source
      : null;
  const start = shot.timeline_start_us;
  const end = start + shot.duration_us;
  useLayoutEffect(() => {
    const sheet = frame.current!;
    const { playheadUs, isPlaying, playbackRate } = useStore.getState();
    const previous = prepared.current;
    prepared.current = undefined;
    const elapsed = playheadUs - start;
    const entering =
      elapsed === 0 || (isPlaying && playbackRate > 0 && elapsed > 0 && elapsed < 200000);
    const show = previous && previous.url === url && previous.inUs === inUs && entering;
    const begin = performance.now();
    let raf = 0,
      timer = 0,
      blocked = 0,
      release: (() => void) | undefined;
    function warm() {
      const s = useStore.getState();
      // Don't compete with the active player on fast shuttles, short cuts
      // or while an import, a filmstrip or an export is already decoding.
      if (
        typeof VideoFrame !== "function" ||
        !upcoming ||
        s.busyLabel ||
        s.playbackRate !== 1 ||
        (s.isPlaying && end - s.playheadUs < 160000) ||
        document.hidden ||
        document.querySelector("dialog[open]")
      )
        return;
      if (document.querySelector("[data-frame-decoder]")) {
        if (blocked++ < 3) timer = window.setTimeout(warm, 160);
        return;
      }
      const entry = { url: upcoming, inUs: nextIn };
      sampler.current ??= document.createElement("video");
      release = prepare(sampler.current, sheet, entry, () => {
        prepared.current = entry;
        release = undefined;
      });
    }
    function finish() {
      sheet.hidden = true;
      if (!upcoming) sheet.width = 0;
      else if (sheet.width) sheet.getContext("2d")?.clearRect(0, 0, sheet.width, sheet.height);
      // Debounce fast user scrubs. The next frame reuses this same surface
      // only after the current one has been handed to native playback.
      const delay = isPlaying && end - start >= 800000 ? 300 : 160;
      if (upcoming) timer = window.setTimeout(warm, Math.max(0, delay - (performance.now() - begin)));
    }
    if (show) {
      sheet.hidden = false;
      let aligned = false;
      const reveal = () => {
        const v = player.current,
          s = useStore.getState();
        if (
          !v ||
          v.error ||
          s.playbackRate < 0 ||
          (!s.isPlaying && s.playheadUs !== start) ||
          performance.now() - begin > 650
        )
          return finish();
        // In WebKit loadeddata may still be the discarded source frame 0.
        const ready =
          v.currentSrc === v.src &&
          v.readyState >= 2 &&
          !v.seeking &&
          v.currentTime * 1e6 + 1000 >= inUs;
        if (ready && aligned) return finish();
        aligned = ready;
        raf = requestAnimationFrame(reveal);
      };
      raf = requestAnimationFrame(reveal);
    } else finish();
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      release?.();
      sheet.hidden = true;
    };
  }, [shot.shot_id, start, end, inUs, url, upcoming, nextIn, player]);
  return (
    <canvas
      ref={frame}
      width={0}
      hidden
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        objectFit: "contain",
        background: "var(--media-matte)",
      }}
    />
  );
}
