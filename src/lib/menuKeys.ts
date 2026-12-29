import { isTauriEnv } from "./api";

export function macDesktop() {
  return isTauriEnv() && /Mac/.test(navigator.platform);
}

let attached = false;
export function setMenuKeys(value: boolean) {
  attached = value;
}

// AppKit handles these accelerators after the menu bridge acknowledges its
// first context. All single-key editing stays local to the active editor.
export function menuOwnsKey(e: KeyboardEvent) {
  if (!attached || !e.metaKey || e.ctrlKey || e.altKey) return false;
  return (
    e.code === "KeyS" || e.code === "KeyZ" || (!e.shiftKey && ["KeyE", "KeyO", "KeyN"].includes(e.code))
  );
}
