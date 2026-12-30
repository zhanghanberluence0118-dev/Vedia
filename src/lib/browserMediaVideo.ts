import { useEffect, useRef } from "react";

// A removed, paused video may retain its entire frame queue until GC. Let
// React commit the removal first. Strict Mode effect replays, URL changes
// on the same element and a hidden tab all leave the player connected.
export function usePreviewVideoRef(url: string | null | undefined) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video || !url?.startsWith("blob:")) return;
    return () => {
      if (video.isConnected || video.getAttribute("src") !== url) return;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [url]);
  return ref;
}
