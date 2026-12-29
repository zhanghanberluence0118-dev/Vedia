import { useEffect, useRef } from "react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { downloadBlob, safeStem } from "../lib/browserFiles";
import { chooseLocalFiles } from "../lib/localFile";
import type { PortableProgress } from "../lib/portable";
import type { Project } from "../types/vedia";
import type { PendingDocument } from "../lib/browserProject";

const jobLabels = {
  prepare: "正在核对素材",
  pack: "正在打包工程",
  unpack: "正在校验工程包",
};

export function useBrowserTransfer() {
  const active = useRef<AbortController>();
  useEffect(() => () => active.current?.abort(), []);

  function start(label: string) {
    const controller = new AbortController();
    const { signal } = controller;
    const { setBusy } = useWorkbenchStore.getState();
    const cancel = () => controller.abort();
    function end() {
      signal.removeEventListener("abort", end);
      if (active.current !== controller) return;
      active.current = undefined;
      if (useWorkbenchStore.getState().busyAction?.cancel === cancel) setBusy(null);
    }
    signal.addEventListener("abort", end, { once: true });
    active.current = controller;
    setBusy(label, { cancel });
    return {
      signal,
      onProgress(p: PortableProgress) {
        if (signal.aborted) return;
        const total = p.total || p.filesTotal;
        const done = p.total ? p.loaded : p.filesDone;
        const percent = total ? Math.min(100, Math.floor((100 * done) / total)) : undefined;
        const state = useWorkbenchStore.getState();
        if (state.busyLabel === jobLabels[p.phase] && state.busyAction?.percent === percent) return;
        setBusy(jobLabels[p.phase], { cancel, percent });
      },
      end,
    };
  }

  async function run<T>(label: string, task: (job: ReturnType<typeof start>) => Promise<T>) {
    if (active.current || useWorkbenchStore.getState().busyLabel) return;
    const job = start(label);
    try {
      return await task(job);
    } catch (error) {
      if (!job.signal.aborted) throw error;
    } finally {
      job.end();
    }
  }

  const open = (source?: File) =>
    run(
      source ? "正在打开工程…" : "选择工程文件",
      async (job): Promise<PendingDocument | undefined> => {
        const file = source ?? (await chooseLocalFiles(".zip,.json,.vedia", false, job.signal))[0];
        if (!file || job.signal.aborted) return;
        const { readBrowserProject } = await import("../lib/browserProject");
        if (job.signal.aborted) return;
        const next = await readBrowserProject(file, job);
        if (job.signal.aborted) {
          next.release();
          return;
        }
        return next;
      },
    );
  const save = (snapshot: Project) =>
    run("正在准备工程包", async (job) => {
      const { bundleProject } = await import("../lib/browserProject");
      if (job.signal.aborted) return;
      const bytes = await bundleProject(snapshot, job);
      if (job.signal.aborted) return;
      const name = safeStem(snapshot.name) + ".vedia.zip";
      downloadBlob(bytes, name);
      return name;
    });
  return { open, save };
}
