import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function hasBlockingModal() {
  return !!document.querySelector(
    'dialog[open]:not([data-workbench-drawer]), [role="dialog"]:not([data-workbench-drawer]), [role="alertdialog"]',
  );
}

// Keep dialogs in the browser's top layer. Close on unmount before React
// removes the element so the browser can restore focus to the invoker.
export function Modal({
  label,
  describedBy,
  className = "",
  close,
  dismissOutside,
  onPaste,
  onCopy,
  onKeyDown,
  children,
}: {
  label: string;
  describedBy?: string;
  className?: string;
  close?: () => void;
  dismissOutside?: boolean;
  onPaste?: React.ClipboardEventHandler<HTMLDialogElement>;
  onCopy?: React.ClipboardEventHandler<HTMLDialogElement>;
  onKeyDown?: React.KeyboardEventHandler<HTMLDialogElement>;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const outside = useRef(false);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function onBackdrop(e: React.PointerEvent<HTMLDialogElement>) {
    if (e.target !== e.currentTarget) return false;
    const rect = e.currentTarget.getBoundingClientRect();
    return (
      e.clientX < rect.left ||
      e.clientX >= rect.right ||
      e.clientY < rect.top ||
      e.clientY >= rect.bottom
    );
  }
  return createPortal(
    <dialog
      ref={dialog}
      className={"vd-modal " + className}
      aria-label={label}
      aria-describedby={describedBy}
      onPaste={onPaste}
      onCopy={onCopy}
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        // React propagates cancel through portals. Escape belongs to the
        // topmost dialog, even when both are mounted by the same component.
        e.stopPropagation();
        e.preventDefault();
        close?.();
      }}
      onPointerDown={(e) => {
        outside.current = onBackdrop(e);
      }}
      onPointerUp={(e) => {
        if (dismissOutside && outside.current && onBackdrop(e)) close?.();
        outside.current = false;
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}
