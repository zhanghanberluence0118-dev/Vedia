import { useEffect } from "react";
import { advancePlayhead } from "../lib/transport";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";

// Drive a single timeline, including silent gaps, reverse playback and
// independent media clocks. No React render is needed here between cuts.
export function useProgramClock(total: number) {
  const playing = useStore((s) => s.isPlaying);
  const beyond = useStore((s) => s.playheadUs > total);
  useEffect(() => {
    if (!beyond && (!playing || total)) return;
    const s = useStore.getState();
    s.setIsPlaying(false);
    s.setPlayheadUs(total);
  }, [beyond, playing, total]);

  useEffect(() => {
    if (!playing || !total) return;
    let last = performance.now(),
      id = 0;
    function frame(now: number) {
      const s = useStore.getState();
      if (!s.isPlaying) return;
      const dt = Math.round((now - last) * 1000);
      last = now;
      const next = advancePlayhead(s.playheadUs, dt, s.playbackRate, total, s.loopRange);
      s.setPlayheadUs(next.time);
      if (next.stop) {
        s.setIsPlaying(false);
        return;
      }
      id = requestAnimationFrame(frame);
    }
    function pauseHidden() {
      // Browsers throttle RAF in the background while audio keeps playing.
      if (document.hidden) useStore.getState().setIsPlaying(false);
    }
    id = requestAnimationFrame(frame);
    document.addEventListener("visibilitychange", pauseHidden);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("visibilitychange", pauseHidden);
    };
  }, [playing, total]);
  return playing;
}
