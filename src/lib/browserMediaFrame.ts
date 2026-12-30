/**
 * WebKit can report loadeddata and seeked yet paint transparent frames from a
 * detached or display:none video. Keep the sampler in layout, isolated from
 * player styles and controls. Its owner still handles media source cleanup.
 */
export function mountFrameDecoder(video: HTMLVideoElement): () => void {
  const host = document.createElement("div");
  host.dataset.frameDecoder = "";
  host.inert = true;
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "position:fixed;top:0;left:0;width:4px;height:4px;visibility:hidden;overflow:hidden;pointer-events:none";
  const root = host.attachShadow({ mode: "closed" });
  root.append(video);
  document.body.append(host);
  return () => {
    if (video.parentNode === root) video.remove();
    host.remove();
  };
}

export const frameRetryMs = [4, 12, 32, 64] as const;

// A seeked event may precede the new picture. Check one snapshot and
// release it before retrying. A poster or strip can accept a held frame.
// A preload requires a verified match or the player handles the cut.
export function drawDecodedFrame(
  video: HTMLVideoElement,
  context: CanvasRenderingContext2D,
  targetUs: number,
  attempt: number | { requireFresh: true; initialTimestamp?: number },
  rect = { x: 0, y: 0, width: context.canvas.width, height: context.canvas.height },
) {
  if (video.readyState < 2 || video.seeking) return false;
  const { x, y, width, height } = rect;
  const paint = (source: HTMLVideoElement | VideoFrame) => {
    context.drawImage(source, x, y, width, height);
    // An empty read would flatten to black in JPEG. Real black is opaque.
    if (context.getImageData(x + width / 2, y + height / 2, 1, 1).data[3]) return true;
    const pixels = context.getImageData(x, y, Math.max(1, width), Math.max(1, height)).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true;
    return false;
  };
  if (typeof VideoFrame === "function") {
    let frame: VideoFrame | undefined;
    try {
      frame = new VideoFrame(video);
      if (typeof attempt === "number") {
        if (frame.duration && frame.timestamp + frame.duration < targetUs - 200) return false;
        // WebKit may omit duration. Allow genuinely held frames to settle.
        if (!frame.duration && frame.timestamp + 50_000 < targetUs && attempt < 3) return false;
      } else {
        if (frame.duration) {
          if (frame.timestamp + frame.duration <= targetUs || frame.timestamp > targetUs + 200)
            return false;
        } else if (targetUs > 0) {
          // In WebKit frame 0 of a reordered H.264 stream may have PTS
          // 80 ms, exactly matching a two-frame in point before seeking.
          // Without the source origin, wait for the real player instead.
          if (attempt.initialTimestamp == null || frame.timestamp === attempt.initialTimestamp)
            return false;
          const relative = frame.timestamp - attempt.initialTimestamp;
          // No duration means a nearby frame is not proof of coverage.
          if (Math.abs(relative - targetUs) > 200) return false;
        }
      }
      // Older WebKit snapshots expose unrotated camera pixels without a
      // rotation field. Keep the timestamp check, then synchronously draw
      // the same paused element so its display matrix is respected.
      return paint("rotation" in frame ? frame : video);
    } catch (error) {
      if (error instanceof DOMException && error.name === "InvalidStateError") return false;
      // Some browser versions expose VideoFrame but cannot construct it
      // from a video element or use it as a canvas source.
      const unsupported =
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "NotSupportedError");
      if (!unsupported) throw error;
    } finally {
      frame?.close();
    }
  }
  return typeof attempt === "number" && attempt >= 2 && paint(video);
}
