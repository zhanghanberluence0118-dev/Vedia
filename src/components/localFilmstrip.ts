import { drawDecodedFrame, frameRetryMs, mountFrameDecoder } from "../lib/browserMediaFrame";

function drawCell(
  video: HTMLVideoElement,
  context: CanvasRenderingContext2D,
  index: number,
  target: number,
  attempt: number,
) {
  const scale = Math.min(128 / video.videoWidth, 72 / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  return drawDecodedFrame(video, context, target, attempt, {
    x: index * 128 + (128 - width) / 2,
    y: (72 - height) / 2,
    width,
    height,
  });
}

// Match preview_sheet's eight 128×72 cells without playing the source.
// Only browser-owned local blobs are eligible.
export function localFilmstrip(path: string, startUs: number, endUs: number, signal: AbortSignal) {
  return new Promise<Blob | null>((resolve) => {
    if (
      signal.aborted ||
      !path.startsWith("blob:") ||
      !Number.isSafeInteger(startUs) ||
      !Number.isSafeInteger(endUs) ||
      startUs < 0 ||
      endUs <= startUs ||
      endUs - startUs > 60_000_000
    )
      return resolve(null);
    const video = document.createElement("video");
    const sheet = document.createElement("canvas");
    sheet.width = 8 * 128;
    sheet.height = 72;
    const context = sheet.getContext("2d", { willReadFrequently: true });
    if (!context) return resolve(null);
    const unmount = mountFrameDecoder(video);
    let index = 0;
    let target = 0;
    let retry = 0;
    let finished = false;
    const stop = () => finish(null);
    const timer = window.setTimeout(stop, 8000);

    function finish(image: Blob | null) {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      window.clearTimeout(retry);
      signal.removeEventListener("abort", stop);
      video.onloadedmetadata = video.onseeked = video.onerror = null;
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } finally {
        unmount();
        resolve(image);
      }
    }

    function seek() {
      target = startUs + ((index + 0.5) * (endUs - startUs)) / 8;
      try {
        video.currentTime = target / 1e6;
      } catch {
        stop();
      }
    }

    signal.addEventListener("abort", stop, { once: true });
    video.muted = true;
    video.playsInline = true;
    // Only local blobs reach this decoder. Eager playback buffering can
    // interrupt the very first seek into larger files in WebKit.
    video.preload = "metadata";
    video.onerror = stop;
    video.onloadedmetadata = () => {
      if (!video.videoWidth || !video.videoHeight || video.duration * 1e6 <= startUs) return stop();
      seek();
    };
    const sample = (attempt: number) => {
      if (finished) return;
      try {
        if (!drawCell(video, context, index, target, attempt)) {
          if (attempt === frameRetryMs.length) return stop();
          retry = window.setTimeout(() => sample(attempt + 1), frameRetryMs[attempt]);
          return;
        }
        index++;
        if (index < 8) seek();
        else {
          video.onseeked = null;
          sheet.toBlob(finish, "image/jpeg", 0.86);
        }
      } catch {
        stop();
      }
    };
    video.onseeked = () => {
      window.clearTimeout(retry);
      sample(0);
    };
    video.src = path;
  });
}
