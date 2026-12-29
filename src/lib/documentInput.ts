import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";

let composing: EventTarget | null = null;
export function composingText() {
  return !!composing && document.activeElement === composing;
}

// A sidebar rename is a cancellable text draft until blur. Read the snapshot
// only after that blur has fully dispatched, including synchronous React work.
export function finishDocumentInput() {
  const state = store.getState();
  if (state.busyLabel) return;
  if (composingText()) {
    state.showToast("info", "请先确认正在输入的文字。");
    return;
  }
  const element = document.activeElement;
  if (element instanceof HTMLInputElement && element.hasAttribute("data-document-input")) {
    flushSync(() => element.blur());
  }
  store.getState().finishEditing();
  return store.getState();
}

export function useDocumentInput(browser: boolean) {
  useLayoutEffect(() => {
    const start = (event: CompositionEvent) => {
      composing = event.target;
    };
    const end = (event: Event) => {
      if (composing === event.target) composing = null;
    };
    function leave(event: BeforeUnloadEvent) {
      const state = store.getState();
      const el = document.activeElement;
      const pending =
        el instanceof HTMLInputElement &&
        el.hasAttribute("data-document-input") &&
        el.value !== el.defaultValue;
      if (state.project === state.savedProject && !pending && !composingText()) return;
      event.preventDefault();
      event.returnValue = true;
    }
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("focusout", end, true);
    if (browser) window.addEventListener("beforeunload", leave);
    return () => {
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
      document.removeEventListener("focusout", end, true);
      window.removeEventListener("beforeunload", leave);
      composing = null;
    };
  }, [browser]);
}
