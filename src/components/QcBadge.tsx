import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriEnv } from "../lib/api";
import { inspectEpisode, summarizeQc } from "../lib/qc";
import { offlineIds } from "../lib/projectMedia";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import "../styles/production.css";

export function useMissingAssets(project: Project) {
  const [missing, setMissing] = useState<Set<string>>(() => new Set(offlineIds(project)));
  useEffect(() => {
    let active = true;
    const local = new Set(offlineIds(project));
    setMissing(local);
    if (!isTauriEnv()) return;
    invoke<string[]>("missing_assets", { project })
      .then((ids) => {
        if (active) setMissing(new Set([...local, ...ids]));
      })
      .catch(() => {
        if (active) setMissing(local);
      });
    return () => {
      active = false;
    };
  }, [project]);
  return missing;
}

export function useQcReport(project: Project) {
  const missing = useMissingAssets(project);
  return useMemo(() => {
    const findings = inspectEpisode(project, missing);
    return { findings, summary: summarizeQc(findings) };
  }, [project, missing]);
}

export function QcBadge({ open }: { open: () => void }) {
  const project = useWorkbenchStore((s) => s.project);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const { summary } = useQcReport(project);
  return (
    <button
      className="qc-badge"
      data-level={summary.blocking ? "blocking" : summary.warning ? "warning" : "ok"}
      disabled={busy}
      onClick={open}
      aria-label={"成片质检 · " + summary.label}
      title={"成片质检 · " + summary.label + "。不阻止继续导出。"}
    >
      {summary.label}
    </button>
  );
}
