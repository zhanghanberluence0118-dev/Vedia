import type { EditAction } from "./editActions";
import { useLayoutEffect, useRef } from "react";

// Native menus, the command search and visible controls act on the same
// mounted view. Commands operate on the current selection, never a captured
// project snapshot or an element found by its translated label.
export type WorkbenchCommand =
  | EditAction
  | "palette"
  | "shortcuts"
  | "review-note"
  | "review-list"
  | "transcript"
  | "toggle-sidebar"
  | "toggle-inspector"
  | "toggle-timeline"
  | "add-picture"
  | "add-voice"
  | "add-music"
  | "workspace-cut"
  | "workspace-select"
  | "workspace-review"
  | "workspace-reset"
  | "project-menu"
  | "project-new"
  | "project-example"
  | "project-tide"
  | "project-open"
  | "project-save"
  | "project-save-as"
  | "export-video"
  | "export-still"
  | "copy-still"
  | "export-board"
  | "export-jianying"
  | "export-fcpxml"
  | "export-srt"
  | "export-csv"
  | "import-script"
  | "import-board"
  | "manage-media"
  | "import-folders"
  | "archive-project"
  | "qc-panel"
  | "episode-template"
  | "rename-shots"
  | "media-sources"
  | "timecode"
  | "cinema"
  | "guides"
  | "grid"
  | "mixer"
  | "captions"
  | "context-loop"
  | "original-preview"
  | "proxy-preview"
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
  useWorkbenchCommands({ [name]: handler });
}
export function useWorkbenchCommands(handler: Partial<Record<WorkbenchCommand, () => void>>) {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useLayoutEffect(() => {
    const receive = (event: Event) => {
      if (event.defaultPrevented) return;
      const name = (event as CustomEvent<WorkbenchCommand>).detail;
      if (!Object.prototype.hasOwnProperty.call(latest.current, name)) return;
      const run = latest.current[name];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener(commandEvent, receive);
    return () => window.removeEventListener(commandEvent, receive);
  }, []);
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
