import { Channel, invoke } from "@tauri-apps/api/core";
import type { Project } from "../types/vedia";
import { uid } from "./time";

export type ArchiveKind = "folder" | "zip";
export interface ArchiveEntry {
  source: string;
  relative: string;
  bytes: number;
  reason: string | null;
  stamp: string;
  references: number;
}
export interface ArchivePlan {
  folder: string;
  entries: ArchiveEntry[];
  bytes: number;
  available: number | null;
  unused: number;
}
export interface ArchiveProgress {
  bytes: number;
  completed: number;
  name: string;
  total?: number;
  count?: number;
}
export interface ArchiveOutput {
  path: string;
  thumbnails?: number;
  skipped?: number;
}
export interface OpenedProject {
  path: string;
  project: Project;
}

export function isArchiveCancel(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "cancelled";
}
export function archivePercent(value: ArchiveProgress, expected?: number) {
  const bytes = value.total ?? expected;
  const ratio = bytes ? value.bytes / bytes : value.count ? value.completed / value.count : 0;
  return Math.min(100, Math.floor(ratio * 100));
}

// Each job owns a progress channel and an ID. Wait for native cleanup even
// after cancellation. A late callback must not affect another document.
export function archiveJob(progress: (value: ArchiveProgress) => void) {
  const jobId = uid();
  const channel = new Channel<ArchiveProgress>();
  let running = false,
    finished = false;
  channel.onmessage = (event) => {
    if (running) progress(event);
  };
  async function run<T>(
    command: "open_browser_archive" | "write_browser_archive" | "write_archive",
    data: Record<string, unknown>,
  ) {
    if (running || finished) throw new Error("本次任务已经开始。");
    running = true;
    try {
      return await invoke<T>(command, { ...data, jobId, progress: channel });
    } finally {
      running = false;
      finished = true;
    }
  }
  return {
    run,
    async cancel() {
      if (running) await invoke("cancel_archive", { jobId });
    },
    get active() {
      return running;
    },
  };
}
