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
