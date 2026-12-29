import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { hasBlockingModal } from "./Modal";

export function useCinema(ref: RefObject<HTMLElement>, playing: boolean) {
  const [cinema, set] = useState(false);
  const [idle, hide] = useState(false);
  const timer = useRef<number>();
  const returnTo = useRef<HTMLElement | null>(null);
  const toggle = useCallback(() => set((value) => !value), []);
  const wake = useCallback(() => {
    if (!cinema) return;
    hide(false);
    window.clearTimeout(timer.current);
    if (playing) timer.current = window.setTimeout(() => hide(true), 2200);
  }, [cinema, playing]);

  useEffect(() => {
    wake();
    return () => window.clearTimeout(timer.current);
  }, [wake]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.repeat ||
        e.defaultPrevented ||
        hasBlockingModal() ||
        document.querySelector('[role="menu"],[data-workbench-drawer]')
      )
        return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === "Escape" && cinema) {
        set(false);
        e.preventDefault();
        return;
      }
      if (
        e.code === "KeyF" &&
        !(
          e.target instanceof Element &&
          e.target.closest('input,select,textarea,[contenteditable="true"]')
        )
      ) {
        e.preventDefault();
        toggle();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [cinema, toggle]);
  useLayoutEffect(() => {
    if (!cinema) {
      // React restores the previous active element at the end of the mutation
      // phase. Re-focus the initiating control after that phase, not in cleanup.
      const trigger = returnTo.current;
      returnTo.current = null;
      if (trigger?.isConnected && !hasBlockingModal()) trigger.focus({ preventScroll: true });
      return;
    }
    const el = ref.current!;
    const root = el.closest<HTMLElement>(".vd-workspace");
    if (!root) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const background = Array.from(
      root.querySelectorAll<HTMLElement>(":scope > header,.vd-panel,.vd-split-slot,.shot-reel"),
    ).filter((item) => !item.inert);
    root.dataset.cinema = "";
    for (const item of background) item.inert = true;
    if (!el.contains(before)) {
      returnTo.current = before;
      el.focus({ preventScroll: true });
    }
    function close() {
      set(false);
    }
    window.addEventListener("vedia:leave-cinema", close);
    return () => {
      window.removeEventListener("vedia:leave-cinema", close);
      delete root.dataset.cinema;
      for (const item of background) item.inert = false;
    };
  }, [cinema, ref]);
  return { cinema, idle: playing && cinema && idle, toggle, wake };
}
