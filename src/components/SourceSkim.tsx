import { useEffect, useRef, type PointerEvent } from "react";
import { formatTimecode } from "../lib/time";

// At most one silent, detached decoder in the entire version pool. Defer its
// creation so crossing a grid of thumbnails doesn't open every source.
type Preview = { host: HTMLDivElement; move: (fraction: number) => void; stop: () => void };
let current: Preview | null = null;

function open(host: HTMLDivElement, url: string, start: number, end: number) {
  current?.stop();
  let video: HTMLVideoElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let raf = 0;
  let target = start;
  let seeking = -1;
  let closed = false;
  const timer = window.setTimeout(load, 90);
  const expiry = window.setTimeout(stop, 8000);

  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(expiry);
    cancelAnimationFrame(raf);
    document.removeEventListener("visibilitychange", stop);
    window.removeEventListener("blur", stop);
    window.removeEventListener("keydown", stop, true);
    window.removeEventListener("pointerdown", stop, true);
    window.removeEventListener("scroll", stop, true);
    if (video) {
      video.onloadeddata = null;
      video.onseeked = null;
      video.onerror = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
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
    if (!host.isConnected || document.querySelector("dialog[open]")) {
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
    const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
    const w = video.videoWidth * scale,
      h = video.videoHeight * scale;
    try {
      ctx.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    } catch {
      stop();
      return;
    }
    clearTimeout(expiry);
    ctx.fillStyle = "#080c17cc";
    ctx.fillRect(0, canvas.height / 2 - 13, 132, 26);
    ctx.fillStyle = "#fff";
    ctx.font = "20px monospace";
    ctx.fillText(formatTimecode(us), 8, canvas.height / 2 + 7);
    ctx.fillStyle = "#818cf8";
    ctx.fillRect(0, canvas.height - 5, (canvas.width * (us - start)) / Math.max(1, end - start), 5);
  }
  function load() {
    if (closed || !host.isConnected) {
      stop();
      return;
    }
    video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onloadeddata = schedule;
    video.onseeked = schedule;
    video.onerror = stop;
    video.src = url;
  }
  document.addEventListener("visibilitychange", stop);
  window.addEventListener("blur", stop);
  window.addEventListener("keydown", stop, true);
  window.addEventListener("pointerdown", stop, true);
  window.addEventListener("scroll", stop, true);
  current = {
    host,
    stop,
    move(fraction) {
      target = Math.min(end - 1, start + Math.round((end - start) * fraction));
      if (video) schedule();
    },
  };
  return current;
}

export function SourceSkim({ url, start, end }: { url: string; start: number; end: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    return () => {
      if (current?.host === host) current.stop();
    };
  }, [url, start, end]);
  function stop() {
    if (current?.host === ref.current) current.stop();
  }
  function preview(e: PointerEvent<HTMLDivElement>) {
    if (
      e.pointerType !== "mouse" ||
      e.buttons ||
      end <= start ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const host = e.currentTarget;
    const rect = host.getBoundingClientRect();
    if (!rect.width) return;
    const owner = current?.host === host ? current : open(host, url, start, end);
    owner.move(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
  }
  return (
    <div
      ref={ref}
      data-source-skim
      aria-hidden="true"
      className="absolute inset-0"
      onPointerEnter={preview}
      onPointerMove={preview}
      onPointerLeave={stop}
      onPointerCancel={stop}
    />
  );
}
