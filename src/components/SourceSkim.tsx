import { useEffect, useRef, type PointerEvent } from "react";
import { hasBlockingModal } from "./Modal";
import { mountFrameDecoder } from "../lib/browserMediaFrame";
import { formatTimecode } from "../lib/time";

// At most one silent, hidden decoder in the entire version pool. Defer its
// creation so crossing a grid of thumbnails doesn't open every source.
type Preview = { host: HTMLSpanElement; move: (fraction: number) => void; stop: () => void };
let current: Preview | null = null;

function open(host: HTMLSpanElement, url: string, start: number, end: number, immediate: boolean) {
  current?.stop();
  let video: HTMLVideoElement | null = null;
  let unmount: (() => void) | undefined;
  let canvas: HTMLCanvasElement | null = null;
  let raf = 0;
  let target = start;
  let seeking = -1;
  let closed = false;
  const origin = host.getBoundingClientRect();
  const timer = window.setTimeout(load, immediate ? 0 : 90);
  let expiry = 0;

  function onScroll() {
    // Focus and scrollIntoView update the layout synchronously, but dispatch
    // scroll after pointerenter. Do not cancel the new preview for an older
    // scroll, or when another pane (e.g. the playback timeline) moves.
    const rect = host.getBoundingClientRect();
    if (rect.left !== origin.left || rect.top !== origin.top || !host.isConnected) stop();
  }

  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(expiry);
    cancelAnimationFrame(raf);
    document.removeEventListener("visibilitychange", stop);
    window.removeEventListener("blur", stop);
    window.removeEventListener("keydown", stop, true);
    window.removeEventListener("pointerdown", leave, true);
    delete host.dataset.time;
    host.style.removeProperty("--skim-progress");
    window.removeEventListener("scroll", onScroll, true);
    if (video) {
      video.onloadeddata = null;
      video.onseeking = null;
      video.onseeked = null;
      video.onerror = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
      unmount?.();
      video = null;
    }
    if (canvas) {
      canvas.remove();
      canvas.width = canvas.height = 0;
      canvas = null;
    }
    if (current?.host === host) current = null;
  }

  function schedule() {
    if (raf || closed) return;
    raf = requestAnimationFrame(render);
  }

  function render() {
    raf = 0;
    if (closed || !video || video.seeking || video.readyState < 2) return;
    if (!host.isConnected || hasBlockingModal() || document.querySelector('[role="menu"]')) {
      stop();
      return;
    }
    const us = Math.min(target, Math.max(0, Math.round(video.duration * 1e6) - 1000));
    if (!Number.isFinite(us)) return;
    if (seeking !== us) {
      seeking = us;
      if (Math.abs(video.currentTime - us / 1e6) > 0.001) {
        try {
          video.currentTime = us / 1e6;
        } catch {
          stop();
        }
        return;
      }
    }
    if (!video.videoWidth || !video.videoHeight) return;
    const width = host.clientWidth,
      height = host.clientHeight;
    if (!width || !height) {
      stop();
      return;
    }
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "w-full h-full pointer-events-none";
      canvas.width = width * 2;
      canvas.height = height * 2;
      host.append(canvas);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      stop();
      return;
    }
    const fit = video.videoHeight > video.videoWidth ? Math.min : Math.max;
    const scale = fit(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
    const w = video.videoWidth * scale,
      h = video.videoHeight * scale;
    try {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    } catch {
      stop();
      return;
    }
    const shown = Math.round(video.currentTime * 1e6);
    host.dataset.time = formatTimecode(shown);
    host.style.setProperty(
      "--skim-progress",
      Math.max(0, Math.min(100, (100 * (shown - start)) / Math.max(1, end - start))) + "%",
    );
  }
  function leave(e: Event) {
    if (!(e.target instanceof Node) || !host.contains(e.target)) stop();
  }
  function load() {
    if (closed || !host.isConnected) {
      stop();
      return;
    }
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = url.startsWith("blob:") ? "metadata" : "auto";
    video.onloadeddata = schedule;
    // WebKit may clamp an unfinished WebM to a buffered frame and dispatch
    // only "seeking", already settled. Label the actual frame in that case.
    video.onseeking = () => {
      if (video && !video.seeking) schedule();
    };
    video.onseeked = schedule;
    video.onerror = stop;
    unmount = mountFrameDecoder(video);
    video.src = url;
  }
  document.addEventListener("visibilitychange", stop);
  window.addEventListener("blur", stop);
  window.addEventListener("keydown", stop, true);
  window.addEventListener("pointerdown", leave, true);
  window.addEventListener("scroll", onScroll, true);
  current = {
    host,
    stop,
    move(fraction) {
      clearTimeout(expiry);
      expiry = window.setTimeout(stop, 8000);
      target = Math.min(end - 1, start + Math.round((end - start) * fraction));
      if (video) schedule();
    },
  };
  return current;
}

export function SourceSkim({ url, start, end }: { url: string; start: number; end: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  useEffect(() => {
    const host = ref.current;
    return () => {
      if (current?.host === host) current.stop();
      press.current = null;
    };
  }, [url, start, end]);
  function stop() {
    if (current?.host === ref.current) current.stop();
  }
  function preview(e: PointerEvent<HTMLSpanElement>) {
    const host = e.currentTarget;
    const pointer = press.current;
    if (pointer && pointer.id === e.pointerId) {
      if (!dragged.current && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) >= 4) {
        dragged.current = true;
        host.dataset.dragging = "";
      }
    } else if (
      e.pointerType !== "mouse" ||
      e.buttons ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    if (end <= start) return;
    const rect = host.getBoundingClientRect();
    if (!rect.width) return;
    const owner = current?.host === host ? current : open(host, url, start, end, !!pointer);
    owner.move(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
  }
  function release(e: PointerEvent<HTMLSpanElement>) {
    if (e.pointerId !== press.current?.id) return;
    press.current = null;
    delete e.currentTarget.dataset.dragging;
    stop();
  }
  return (
    <span
      ref={ref}
      data-source-skim
      aria-hidden="true"
      className="take-skim absolute inset-0"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || e.ctrlKey) return;
        press.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        dragged.current = false;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerEnter={preview}
      onPointerMove={preview}
      onPointerLeave={() => {
        if (!press.current) stop();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onClick={(e) => {
        // WebKit/Chromium still send click to a captured target after a drag.
        // A skimming gesture must never change the active take or undo history.
        if (dragged.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    />
  );
}
