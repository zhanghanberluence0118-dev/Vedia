import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../lib/api";
import { downloadBlob } from "../lib/browserFiles";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { formats, type BrowserFormat, type ReviewEncoding } from "../lib/delivery";
import type { Project } from "../types/vedia";
import type { BrowserRenderRange } from "../lib/browserRenderPlan";

export function useReviewDelivery() {
  const controller = useRef<AbortController>();
  const [progress, setProgress] = useState<number | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const [format, setFormat] = useState<BrowserFormat>("webm");
  async function render(
    output: Project,
    range?: BrowserRenderRange,
    subtitle = false,
    encoding: ReviewEncoding = { format: "webm", maxEdge: 1280 },
  ) {
    const state = useWorkbenchStore.getState();
    if (controller.current || state.busyLabel) return;
    const current = new AbortController();
    controller.current = current;
    const { signal } = current;
    state.setIsPlaying(false);
    setFormat(encoding.format);
    state.setBusy("正在导出 " + formats[encoding.format] + "…");
    setProgress(0);
    try {
      const { buildReviewFile } = await import("../lib/browserDelivery");
      if (signal.aborted) return;
      const { file, name } = await buildReviewFile(output, subtitle, {
        range,
        signal,
        ...encoding,
        onProgress: (value) => {
          if (!signal.aborted) setProgress(value);
        },
      });
      if (signal.aborted) return;
      downloadBlob(file, name);
      state.showToast(
        "info",
        "已开始下载「" + name + "」 · " + (file.size / 1048576).toFixed(1) + " MiB",
      );
    } catch (error) {
      if (!signal.aborted) state.showToast("error", "导出失败。" + errorMessage(error));
    } finally {
      if (signal.aborted) state.showToast("info", "已取消导出，没有下载未完成的视频。");
      if (controller.current === current) {
        controller.current = undefined;
        state.setBusy(null);
        setProgress(null);
      }
    }
  }
  return { progress, format, render, cancel: () => controller.current?.abort() };
}
