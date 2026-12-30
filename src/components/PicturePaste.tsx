import { useEffect, useState } from "react";
import { composingText } from "../lib/documentInput";
import { editingText, pastedPictures } from "../lib/picturePaste";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { DeferredDialog } from "./DeferredDialog";
import { hasBlockingModal } from "./Modal";

const load = () => import("./BoardImport");

export function PicturePaste() {
  const [request, setRequest] = useState<{ file: File; serial: number }>();
  const serial = store((s) => s.documentSerial);
  const close = () => setRequest(undefined);
  useEffect(() => {
    if (request) {
      if (request.serial !== serial) close();
      return;
    }
    function paste(e: ClipboardEvent) {
      if (
        e.defaultPrevented ||
        composingText() ||
        editingText(e.target) ||
        editingText(document.activeElement) ||
        hasBlockingModal() ||
        document.querySelector('[role="menu"]')
      )
        return;
      const state = store.getState();
      if (state.busyLabel) return;
      const files = pastedPictures(e.clipboardData);
      if (!files) return;
      e.preventDefault();
      if (files.length !== 1) {
        state.showToast("info", "请一次粘贴一张图片。");
        return;
      }
      state.setIsPlaying(false);
      setRequest({ file: files[0], serial: state.documentSerial });
    }
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [request, serial]);
  if (!request || request.serial !== serial) return null;
  return <DeferredDialog load={load} props={{ close, incoming: request.file }} close={close} />;
}
