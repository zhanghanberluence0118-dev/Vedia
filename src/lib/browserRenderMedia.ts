import type { Asset } from "../types/vedia";
import { mountFrameDecoder } from "./browserMediaFrame";
import type { RenderJob } from "./browserRenderJob";

async function event(
  el: HTMLVideoElement,
  name: "loadedmetadata" | "seeked",
  start: () => void,
  job: RenderJob,
  message: string,
) {
  let cleanup = () => {};
  try {
    await job.wait(
      new Promise<void>((resolve, reject) => {
        const ok = () => resolve();
        const bad = () => reject();
        el.addEventListener(name, ok);
        el.addEventListener("error", bad);
        cleanup = () => {
          el.removeEventListener(name, ok);
          el.removeEventListener("error", bad);
        };
        start();
      }),
      message,
    );
  } finally {
    cleanup();
  }
}

export function seekFrame(video: HTMLVideoElement, seconds: number, job: RenderJob, message: string) {
  if (video.error) throw new Error(message);
  if (Math.abs(video.currentTime - seconds) < 0.000001 && video.readyState >= 2) return;
  return event(
    video,
    "seeked",
    () => {
      video.currentTime = seconds;
    },
    job,
    message,
  );
}

// Keep only one native decoder open and release its URL even if cancellation
// interrupts a pending metadata read, frame seek or encoder wait.
export async function withMedia<T>(
  asset: Asset,
  job: RenderJob,
  read: (video: HTMLVideoElement) => Promise<T>,
) {
  const file = job.source(asset);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  // Seek as soon as the container clock is available. Eagerly decoding
  // the beginning of a large Blob can make a later marked range unseekable.
  video.preload = "metadata";
  const unmount = mountFrameDecoder(video);
  const error = "无法读取「" + asset.file_name + "」的画面或时长，请检查文件或改用桌面版。";
  let url = "";
  try {
    url = URL.createObjectURL(file);
    await event(
      video,
      "loadedmetadata",
      () => {
        video.src = url;
      },
      job,
      error,
    );
    if (!Number.isFinite(video.duration)) await seekFrame(video, 1e10, job, error);
    if (!(video.duration > 0) || !Number.isFinite(video.duration)) throw new Error(error);
    return await read(video);
  } finally {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } finally {
      unmount();
      if (url) URL.revokeObjectURL(url);
    }
  }
}
