import { useEffect, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { WorkbenchCommand } from "../lib/commands";
import { composingText, finishDocumentInput } from "../lib/documentInput";
import { macDesktop, setMenuKeys } from "../lib/menuKeys";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { commandCatalog } from "./commandCatalog";
import { hasBlockingModal } from "./Modal";
import type { WorkspaceLayout } from "./useWorkspaceLayout";

export const macMenuCommands = [
  "project-new",
  "project-open",
  "project-save",
  "project-save-as",
  "import-script",
  "import-board",
  "import-folders",
  "manage-media",
  "archive-project",
  "export-video",
  "export-fcpxml",
  "export-jianying",
  "export-srt",
  "export-csv",
  "undo",
  "redo",
  "search-shots",
  "split",
  "join",
  "trim",
  "duplicate",
  "remove",
  "mark-in",
  "mark-out",
  "mark-clear",
  "play-marked",
  "review-note",
  "workspace-cut",
  "workspace-select",
  "workspace-review",
  "toggle-sidebar",
  "toggle-inspector",
  "toggle-timeline",
  "workspace-reset",
  "cinema",
  "palette",
  "shortcuts",
] as const satisfies readonly WorkbenchCommand[];
const commands: ReadonlySet<string> = new Set(macMenuCommands);

function context() {
  const { busyLabel, undoStack, redoStack } = store.getState();
  const el = document.activeElement;
  const typing = !!(
    el instanceof HTMLElement &&
    (el.isContentEditable ||
      el.matches(
        'textarea,select,[role="textbox"],input:not([type="range"],[type="radio"],[type="checkbox"],[type="button"])',
      ))
  );
  return {
    typing,
    canUndo: !!undoStack.length,
    canRedo: !!redoStack.length,
    blocked:
      !!busyLabel || composingText() || hasBlockingModal() || !!document.querySelector('[role="menu"]'),
  };
}

export function useMacMenu(layout: WorkspaceLayout, run: (id: WorkbenchCommand) => void) {
  const current = useRef({ layout, run });
  useLayoutEffect(() => {
    current.current = { layout, run };
  });
  useEffect(() => {
    if (!macDesktop()) return;
    let disposed = false,
      installed = false,
      updating = false,
      dirty = false;
    let last = "";
    const detach = () =>
      invoke("edit_context", {
        attached: false,
        typing: true,
        canUndo: false,
        canRedo: false,
        blocked: true,
      }).catch(() => {});
    function receive(id: string) {
      if (!installed || disposed || !commands.has(id)) return;
      // Events can outlive a focus change, a save panel, or even an edit.
      // Read the live context a second time before dispatching.
      const { blocked, typing } = context();
      if (blocked || (typing && (id === "undo" || id === "redo"))) return;
      if (!finishDocumentInput()) return;
      if (id === "palette") return current.current.run(id);
      const row = commandCatalog(current.current.layout).find((r) => r.command === id);
      if (!row) return;
      if (row.disabled) {
        store.getState().showToast("info", row.disabled);
        return;
      }
      current.current.run(row.command);
    }
    // Serialize IPC replies. Never send an edit for each playback tick or each
    // typed letter. Only the four booleans identifying menu state cross IPC.
    async function sync() {
      if (updating || disposed) return;
      updating = true;
      try {
        while (dirty && !disposed) {
          dirty = false;
          const ctx = context();
          const signature = JSON.stringify(ctx);
          if (signature === last) continue;
          const ready = await invoke<boolean>("edit_context", { ...ctx, attached: true });
          if (disposed) break;
          last = ready ? signature : "";
          installed = ready === true;
          setMenuKeys(installed);
        }
      } catch {
        installed = false;
        last = "";
        setMenuKeys(false);
        await detach();
      } finally {
        updating = false;
        if (disposed) void detach();
        else if (dirty) void sync();
      }
    }
    function enqueue() {
      if (dirty || disposed) return;
      dirty = true;
      queueMicrotask(() => void sync());
    }
    const events = ["focusin", "focusout", "compositionstart", "compositionend", "close"] as const;
    const observer = new MutationObserver(enqueue);
    let stop: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    async function setup() {
      const unlisten = await getCurrentWindow().listen<string>("vedia:menu", (event) =>
        receive(event.payload),
      );
      if (disposed) {
        unlisten();
        return;
      }
      stop = unlisten;
      unsubscribe = store.subscribe((s, old) => {
        if (
          !!s.busyLabel !== !!old.busyLabel ||
          !!s.undoStack.length !== !!old.undoStack.length ||
          !!s.redoStack.length !== !!old.redoStack.length
        )
          enqueue();
      });
      for (const event of events) document.addEventListener(event, enqueue, true);
      // Menus and most sheets are portals. Other dialogs toggle their native
      // open attribute inside the workspace. Ignore unrelated layout updates.
      observer.observe(document.body, { childList: true });
      const root = document.getElementById("root");
      if (root) observer.observe(root, { subtree: true, attributes: true, attributeFilter: ["open"] });
      enqueue();
    }
    void setup().catch(() => {
      if (!disposed) setMenuKeys(false);
    });
    return () => {
      disposed = true;
      setMenuKeys(false);
      observer.disconnect();
      for (const event of events) document.removeEventListener(event, enqueue, true);
      unsubscribe?.();
      stop?.();
      if (stop && !updating) void detach();
    };
  }, []);
}
