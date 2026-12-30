import { createContext, useContext, type ReactNode } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { isTauriEnv, errorMessage } from "../lib/api";
import { finishDocumentInput } from "../lib/documentInput";
import { offlineIds } from "../lib/projectMedia";
import { restoreDraft, useRecovery, type Draft } from "../lib/recovery";
import { blankProject, useWorkbenchStore } from "../store/useWorkbenchStore";

const confirmReplace = async () => {
  const state = useWorkbenchStore.getState();
  const { setBusy } = state;
  if (state.project === state.savedProject) return true;
  const message = "当前工程有未保存的修改。切换后会放弃这些修改。";
  if (!isTauriEnv()) return window.confirm(message);
  setBusy("等待确认…");
  try {
    return await confirm(message, { kind: "warning", okLabel: "放弃修改", cancelLabel: "返回编辑" });
  } finally {
    setBusy(null);
  }
};

// The start frame and project menu share one autosave lifecycle. Only commit
// a staged draft when its document and the editor we are leaving are current.
function useSession() {
  const project = useWorkbenchStore((s) => s.project);
  const dirty = useWorkbenchStore((s) => s.savedProject !== s.project);
  const recovery = useRecovery(project, dirty);

  const replace = async (draft?: Draft) => {
    const before = finishDocumentInput();
    if (!before) return;
    const { setBusy, loadProject, showToast } = before;
    let pending: Awaited<ReturnType<typeof restoreDraft>> | null = null;
    let restoring = false;
    try {
      if (!(await confirmReplace())) return;
      if (draft) {
        restoring = true;
        setBusy("正在恢复本机草稿…");
        pending = await restoreDraft(draft);
      }
      const current = useWorkbenchStore.getState();
      if (current.documentSerial !== before.documentSerial || current.project !== before.project) {
        showToast("info", "工程有新修改，已停止切换。");
        return;
      }
      const next = pending?.project ?? blankProject();
      recovery.switchDocument(draft);
      loadProject(next, null, !!draft);
      pending = null;
      const missing = draft && !isTauriEnv() ? offlineIds(next).length : 0;
      if (missing) showToast("info", "已恢复副本，" + missing + " 项素材需要在素材管理中重新连接。");
      else showToast("success", draft ? "已恢复副本，请保存到文件。" : "已新建空白工程");
      return true;
    } catch (err) {
      showToast("error", errorMessage(err));
    } finally {
      pending?.release();
      if (restoring) setBusy(null);
    }
  };

  return { recovery, confirmReplace, replace };
}

const Context = createContext<ReturnType<typeof useSession> | null>(null);

export function ProjectSession({ children }: { children: ReactNode }) {
  const session = useSession();
  return <Context.Provider value={session}>{children}</Context.Provider>;
}

export function useProjectSession() {
  const session = useContext(Context);
  if (!session) throw new Error("缺少工程会话。");
  return session;
}
