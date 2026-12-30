import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";
import { shortcutText } from "../lib/keys";
import "./library.css";

export function usePanelSize(ref: RefObject<HTMLElement>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth,
        height = el.clientHeight;
      setSize((old) => (old.width === width && old.height === height ? old : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

export function LibraryThumbnail({ url, fallback }: { url: string | null; fallback: ReactNode }) {
  const [failed, setFailed] = useState<string>();
  return url && failed !== url ? (
    <img
      alt=""
      draggable={false}
      loading="lazy"
      decoding="async"
      src={url}
      onError={() => setFailed(url)}
    />
  ) : (
    fallback
  );
}

export interface MenuPosition {
  x: number;
  y: number;
  trigger: HTMLElement;
}

export function menuBelow(trigger: HTMLElement): MenuPosition {
  const { left, bottom } = trigger.getBoundingClientRect();
  return { x: left, y: bottom + 4, trigger };
}

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  hint?: string;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
}

// The menu lives outside scrolling/virtualized rows. Focus is returned before
// dispatching an action, so a dialog it opens can remember its actual invoker.
export function LibraryMenu({
  label,
  at,
  actions,
  close,
}: {
  label: string;
  at: MenuPosition;
  actions: MenuAction[];
  close: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const finish = useRef(close);
  useLayoutEffect(() => {
    finish.current = close;
  });
  function dismiss() {
    at.trigger.focus({ preventScroll: true });
    finish.current();
  }
  useLayoutEffect(() => {
    const el = menu.current!;
    const buttons = el.querySelectorAll<HTMLButtonElement>("button:enabled");
    el.style.left = Math.max(8, Math.min(at.x, innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top = Math.max(8, Math.min(at.y, innerHeight - el.offsetHeight - 8)) + "px";
    (buttons[0] ?? el).focus({ preventScroll: true });
    function outside(e: Event) {
      if (!(e.target instanceof Node) || !el.contains(e.target)) finish.current();
    }
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", outside);
    window.addEventListener("blur", outside);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", outside);
      window.removeEventListener("blur", outside);
    };
  }, [at]);
  return createPortal(
    <div
      role="menu"
      aria-label={label}
      className="lib-menu vd-glass"
      ref={menu}
      tabIndex={-1}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" || e.key === " ") return;
        e.preventDefault();
        if (e.key === "Escape" || e.key === "Tab") return dismiss();
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : e.key === "ArrowUp"
                ? i - 1
                : e.key === "ArrowDown"
                  ? i + 1
                  : null;
        if (next !== null && items.length) items[(next + items.length) % items.length].focus();
      }}
    >
      {actions.map(({ label, icon: Icon, hint, disabled, danger, separator, run }, index) => (
        <button
          key={index}
          aria-label={label}
          role="menuitem"
          tabIndex={-1}
          disabled={disabled}
          data-danger={danger || undefined}
          data-separator={separator || undefined}
          onPointerMove={(e) => {
            if (e.currentTarget !== document.activeElement)
              e.currentTarget.focus({ preventScroll: true });
          }}
          onClick={() => {
            dismiss();
            run();
          }}
        >
          <Icon size={15} />
          <span className="truncate">{label}</span>
          {hint && <kbd>{shortcutText(hint)}</kbd>}
        </button>
      ))}
    </div>,
    at.trigger.closest("dialog[open]") ?? document.body,
  );
}
