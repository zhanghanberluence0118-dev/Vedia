import { useEffect, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriEnv } from "../lib/api";
import { acceptDocumentDrop, isProjectFile, type DocumentSource } from "../lib/documentDrop";
import { composingText } from "../lib/documentInput";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { hasBlockingModal } from "./Modal";

const notices = {
  unsupported: "请选择本机的 .vedia、.vedia.json 或 .vedia.zip 文件。",
  multiple: "一次只能打开一份工程，请在 Finder 中选中一个文件。",
  overflow: "打开请求较多。已保留前两份工程，其余请稍后再打开。",
};
interface NativeOpen {
  id: string;
  path: string | null;
  issue: keyof typeof notices | null;
}

export function useIncomingDocument(open: (source: DocumentSource) => Promise<void>) {
  const latest = useRef(open);
  useLayoutEffect(() => {
    latest.current = open;
  });
  useEffect(() => acceptDocumentDrop((source) => latest.current(source)), []);
  useEffect(() => {
    if (!isTauriEnv() || !/Mac/.test(navigator.platform)) return;
    let disposed = false;
    let running = false;
    let wake = false;
    let stopWaiting: (() => void) | undefined;
    function blocked() {
      return (
        !!store.getState().busyLabel ||
        composingText() ||
        hasBlockingModal() ||
        !!document.querySelector('[role="menu"]')
      );
    }
    // Observe only while a real Finder request has to wait. Never poll the
    // filesystem or observe normal playback for changes to modal state.
    function waitForEditor() {
      if (stopWaiting) return;
      const check = () => {
        if (disposed || blocked()) return;
        stopWaiting?.();
        void drain();
      };
      const observer = new MutationObserver(check);
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["open", "role"],
      });
      const unsubscribe = store.subscribe((next, prior) => {
        if (next.busyLabel !== prior.busyLabel) queueMicrotask(check);
      });
      const afterInput = () => queueMicrotask(check);
      document.addEventListener("compositionend", afterInput, true);
      document.addEventListener("focusout", afterInput, true);
      stopWaiting = () => {
        observer.disconnect();
        unsubscribe();
        document.removeEventListener("compositionend", afterInput, true);
        document.removeEventListener("focusout", afterInput, true);
        stopWaiting = undefined;
      };
      check();
    }
    async function drain() {
      if (disposed) return;
      wake = true;
      if (running || stopWaiting) return;
      running = true;
      try {
        while (wake && !disposed) {
          wake = false;
          const next = await invoke<NativeOpen | null>("pending_document");
          if (!next || disposed) continue;
          if (blocked()) {
            waitForEditor();
            break;
          }
          if (next.issue || !next.path || !isProjectFile(next.path))
            store.getState().showToast("info", notices[next.issue ?? "unsupported"]);
          else await latest.current(next.path);
          if (disposed) return;
          await invoke("acknowledge_document", { id: next.id });
          wake = true;
        }
      } catch {
        if (!disposed)
          store.getState().showToast("error", "Finder 打开请求未完成，请从工程管理打开文件。");
      } finally {
        running = false;
      }
    }
    // Install before peeking. Finder may already have sent its only event
    // before React mounted. An event while awaiting the reply wakes a new pass.
    const subscription = getCurrentWindow().listen("vedia:open-available", () => void drain());
    void subscription
      .then(() => drain())
      .catch(() => {
        if (!disposed)
          store.getState().showToast("error", "未能接收 Finder 打开请求，请从工程管理打开文件。");
      });
    return () => {
      disposed = true;
      stopWaiting?.();
      void subscription.then((stop) => stop()).catch(() => {});
    };
  }, []);
}
