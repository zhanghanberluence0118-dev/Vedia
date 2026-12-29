import { useLayoutEffect, useRef } from "react";

// Native menus, the command search and visible controls act on the same
// mounted view. Commands operate on the current selection, never a captured
// project snapshot or an element found by its translated label.
export type WorkbenchCommand =
  | "search-shots"
  | "locate-shot"
  | "episode-cuts"
  | "source"
  | "compare"
  | "note"
  | "picture"
  | "voice"
  | "script"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "snap"
  | "trim"
  | "ripple";

const commandEvent = "vedia:command";
const deletionEvent = "vedia:delete-shots";

export function runWorkbenchCommand(name: WorkbenchCommand) {
  return !window.dispatchEvent(new CustomEvent(commandEvent, { detail: name, cancelable: true }));
}

export function useWorkbenchCommand(name: WorkbenchCommand, handler: () => void) {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useLayoutEffect(() => {
    const receive = (event: Event) => {
      if (event.defaultPrevented || (event as CustomEvent).detail !== name) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener(commandEvent, receive);
    return () => window.removeEventListener(commandEvent, receive);
  }, [name]);
}

export function requestDeleteShots(ids: string[]) {
  if (ids.length) window.dispatchEvent(new CustomEvent(deletionEvent, { detail: [...new Set(ids)] }));
}

export function useShotDeletion(handler: (ids: string[]) => void) {
  useLayoutEffect(() => {
    const receive = (event: Event) => handler((event as CustomEvent<string[]>).detail);
    window.addEventListener(deletionEvent, receive);
    return () => window.removeEventListener(deletionEvent, receive);
  }, [handler]);
}
