import { X } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { type Panel, panelNames } from "../lib/layout";
import { Notices } from "./Notices";
import { hasBlockingModal } from "./Modal";
import type { WorkspaceLayout } from "./useWorkspaceLayout";

// Keep each pane mounted while it moves between the dock and a sheet. Input
// state, scroll position and inline renames survive a window resize.
export function WorkspacePanel({
  panel,
  layout,
  children,
}: {
  panel: Panel;
  layout: WorkspaceLayout;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { geometry, dismiss, drawer } = layout;
  const { visible, mode } = geometry[panel];
  const sheet = mode === "overlay";
  const open = drawer === panel;

  useLayoutEffect(() => {
    if (!open) return;
    const el = ref.current!;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = el.closest(".vd-workspace");
    const inactive = Array.from(
      root?.querySelectorAll<HTMLElement>(
        ":scope > header, .vd-panel, .vd-viewer, .vd-split-slot,.shot-reel",
      ) ?? [],
    ).filter((node) => node !== el && !node.inert);
    inactive.forEach((node) => {
      node.inert = true;
    });
    if (!el.contains(previous))
      el.querySelector<HTMLElement>(".vd-drawer-close")?.focus({ preventScroll: true });
    function onKey(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        hasBlockingModal() ||
        document.querySelector('[role="menu"]')
      )
        return;
      if (e.key === "Escape") {
        e.preventDefault();
        dismiss();
      }
      if (e.key === "Tab" && el.isConnected) {
        const items = Array.from(
          el.querySelectorAll<HTMLElement>(
            'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href],[tabindex="0"]',
          ),
        ).filter((n) => n.tabIndex >= 0 && n.getClientRects().length && !n.closest("[inert]"));
        const first = items[0],
          last = items[items.length - 1];
        if (!first || !last) return;
        if (
          !el.contains(document.activeElement) ||
          document.activeElement === (e.shiftKey ? first : last)
        ) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      inactive.forEach((node) => {
        node.inert = false;
      });
      if (previous && previous.isConnected && !el.contains(previous) && !hasBlockingModal()) {
        previous.focus({ preventScroll: true });
      }
      // Keyboard toggles can start on the document body. A closing native
      // dialog may also return focus to a control that was just hidden.
      queueMicrotask(() => {
        if (
          el.isConnected &&
          el.hidden &&
          (document.activeElement === document.body || el.contains(document.activeElement)) &&
          !hasBlockingModal() &&
          !root?.querySelector("[data-workbench-drawer]")
        )
          root
            ?.querySelector<HTMLButtonElement>(`button[aria-controls="workspace-${panel}"]`)
            ?.focus({ preventScroll: true });
      });
    };
  }, [open, dismiss, panel]);
  return (
    <div
      id={"workspace-" + panel}
      className="vd-panel"
      data-panel={panel}
      ref={ref}
      hidden={!visible}
      data-workbench-drawer={open ? "" : undefined}
      data-mode={mode}
      role={open ? "dialog" : undefined}
      aria-label={open ? panelNames[panel] : undefined}
      aria-modal={open ? true : undefined}
    >
      <div className="vd-panel-content">{children}</div>
      {open && <Notices />}
      {sheet && (
        <div className="vd-drawer-heading">
          <span>{panelNames[panel]}</span>
          <button
            className="vd-icon vd-drawer-close"
            aria-label={"收起" + panelNames[panel]}
            onClick={dismiss}
          >
            <X size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
