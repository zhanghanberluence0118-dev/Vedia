import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

// Keep ownership of a drag on the scroll viewport. A long drag can unmount
// its source row many times. Pointer input also avoids competing with Tauri's
// native file drop listener (the OS owns HTML drag-and-drop in the webview).
export function useShotReorder(disabled: boolean, selected: string[]) {
  const cancel = useRef<() => void>();
  const moved = useRef(false);
  useLayoutEffect(() => () => cancel.current?.(), [disabled, selected]);

  function start(e: ReactPointerEvent<HTMLDivElement>) {
    moved.current = false;
    if (
      disabled ||
      e.button !== 0 ||
      !e.isPrimary ||
      e.pointerType === "touch" ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    const target = e.target as HTMLElement;
    const source = target.closest<HTMLElement>("[data-shot-drop]")?.dataset.shotDrop;
    if (!source || target.closest("button,input")) return;
    const { project, busyLabel } = useWorkbenchStore.getState();
    if (busyLabel) return;
    const ids = new Set(selected.includes(source) ? selected : [source]);
    const viewport = e.currentTarget;
    const { pointerId, clientX: x0, clientY: y0 } = e;
    const controller = new AbortController();
    const opts = { capture: true, signal: controller.signal };
    let x = x0,
      y = y0,
      raf = 0;
    let over: HTMLElement | null = null;
    let side: "before" | "after" = "before";
    let ghost: HTMLDivElement | null = null;
    let lastTick = 0;

    function dispose() {
      cancelAnimationFrame(raf);
      controller.abort();
      if (viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
      if (over) delete over.dataset.insert;
      delete viewport.dataset.reordering;
      ghost?.remove();
      cancel.current = undefined;
    }
    function destination() {
      let next = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-shot-drop]") ?? null;
      if (!next || !viewport.contains(next) || ids.has(next.dataset.shotDrop!)) next = null;
      if (over && over !== next) delete over.dataset.insert;
      over = next;
      if (over) {
        const rect = over.getBoundingClientRect();
        side = y < rect.top + rect.height / 2 ? "before" : "after";
        if (over.dataset.insert !== side) over.dataset.insert = side;
      }
    }
    function tick(now: number) {
      raf = 0;
      const rect = viewport.getBoundingClientRect();
      const delta = Math.min(32, now - lastTick);
      lastTick = now;
      const edge = 36;
      const speed =
        x < rect.left || x > rect.right || y < rect.top || y > rect.bottom
          ? 0
          : Math.min(0, y - rect.top - edge) + Math.max(0, y - rect.bottom + edge);
      const top = viewport.scrollTop;
      if (speed) viewport.scrollTop += (speed * delta) / 36;
      destination();
      if (viewport.scrollTop !== top) raf = requestAnimationFrame(tick);
    }
    function move(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      x = event.clientX;
      y = event.clientY;
      if (!moved.current) {
        if (Math.hypot(x - x0, y - y0) < 5) return;
        if (!viewport.isConnected || !event.buttons) return dispose();
        moved.current = true;
        viewport.setPointerCapture(pointerId);
        viewport.focus({ preventScroll: true });
        viewport.dataset.reordering = "";
        ghost = document.createElement("div");
        ghost.className = "shot-drag-ghost";
        ghost.setAttribute("aria-hidden", "true");
        ghost.textContent = `移动 ${ids.size} 镜`;
        (viewport.closest("dialog[open]") ?? document.body).append(ghost);
      }
      event.preventDefault();
      if (ghost)
        ghost.style.transform = `translate(${Math.min(x + 12, innerWidth - 120)}px, ${Math.min(y + 12, innerHeight - 40)}px)`;
      if (!raf) raf = requestAnimationFrame(tick);
    }
    function end(event: PointerEvent) {
      if (event.pointerId !== pointerId) return;
      x = event.clientX;
      y = event.clientY;
      if (moved.current && event.type === "pointerup") destination();
      const id = over?.dataset.shotDrop;
      dispose();
      const state = useWorkbenchStore.getState();
      if (event.type === "pointerup" && id && !state.busyLabel && state.project === project)
        state.moveShots([...ids], id, side);
    }

    cancel.current = dispose;
    window.addEventListener("pointermove", move, opts);
    window.addEventListener("pointerup", end, opts);
    window.addEventListener("pointercancel", end, opts);
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        dispose();
      },
      opts,
    );
    window.addEventListener("blur", dispose, opts);
  }

  return {
    onPointerDownCapture: start,
    onClickCapture(e: React.MouseEvent<HTMLDivElement>) {
      if (e.detail > 0 && moved.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}
