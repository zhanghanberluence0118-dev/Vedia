import { archiveJob, archivePercent, type OpenedProject } from "../lib/nativeArchive";
import { errorMessage } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

export async function openArchive(path: string, parent: string) {
  const { setBusy, showToast } = useWorkbenchStore.getState();
  const label = "正在校验并展开工程包";
  let stopping = false,
    percent = 0;
  const job = archiveJob((value) => {
    if (stopping) return;
    const next = archivePercent(value);
    if (next === percent) return;
    percent = next;
    setBusy(label, { cancel, percent });
  });
  async function cancel() {
    if (stopping || !job.active) return;
    stopping = true;
    setBusy("正在取消并清理…");
    try {
      await job.cancel();
    } catch (error) {
      if (!job.active) return;
      stopping = false;
      setBusy(label, { cancel, percent });
      showToast("error", "未能取消。" + errorMessage(error));
    }
  }
  setBusy(label, { cancel, percent });
  return job.run<OpenedProject>("open_browser_archive", { path, parent });
}
