// Match preview_sheet's eight 128×72 cells without inserting a video into the
// document or playing the source. Only browser-owned local blobs are eligible.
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
    const context = sheet.getContext("2d");
    if (!context) return resolve(null);
    let index = 0;
    let finished = false;
    const stop = () => finish(null);
    const timer = window.setTimeout(stop, 8000);

    function finish(image: Blob | null) {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      video.onloadedmetadata = video.onseeked = video.onerror = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
      resolve(image);
    }

    function seek() {
      const us = startUs + ((index + 0.5) * (endUs - startUs)) / 8;
      video.currentTime = us / 1e6;
    }

    signal.addEventListener("abort", stop, { once: true });
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = stop;
    video.onloadedmetadata = () => {
      if (!video.videoWidth || !video.videoHeight || video.duration * 1e6 <= startUs) return stop();
      seek();
    };
    video.onseeked = () => {
      if (finished) return;
      try {
        const scale = Math.min(128 / video.videoWidth, 72 / video.videoHeight);
        const width = video.videoWidth * scale;
        const height = video.videoHeight * scale;
        context.drawImage(video, index * 128 + (128 - width) / 2, (72 - height) / 2, width, height);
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
    video.src = path;
  });
}
