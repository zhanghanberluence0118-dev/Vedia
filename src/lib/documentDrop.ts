import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { composingText } from "./documentInput";

export type DocumentSource = File | string;
type OpenDocument = (source: DocumentSource) => Promise<void>;
let drop: OpenDocument | undefined;

export function acceptDocumentDrop(open: OpenDocument) {
  drop = open;
  return () => {
    if (drop === open) drop = undefined;
  };
}

export function isProjectFile(path: string) {
  const name = path.split(/[\\/]/).pop() ?? "";
  return /^.+\.vedia(?:\.json|\.zip)?$/i.test(name);
}

// Project drops and media drops are mutually exclusive, including over a shot.
// A browser drop carries File objects, never a path copied out of an external URL.
export function dropDocument(files: readonly DocumentSource[]) {
  if (!files.some((f) => isProjectFile(typeof f === "string" ? f : f.name))) return false;
  if (files.length !== 1) {
    store.getState().showToast("info", "一次只能打开一份工程，请与素材分开拖入。");
  } else if (composingText()) {
    store.getState().showToast("info", "请先确认正在输入的文字，再拖入工程。");
  } else if (drop && !store.getState().busyLabel) {
    void drop(files[0]);
  }
  return true;
}
