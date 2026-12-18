import { Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { ImportScriptModal } from "./components/ImportScriptModal";
import { PreviewStage } from "./components/PreviewStage";
import { RoughTimeline } from "./components/RoughTimeline";
import { ScriptSidebar } from "./components/ScriptSidebar";
import { TopBar } from "./components/TopBar";
import { VersionPool } from "./components/VersionPool";
import { getToolchainStatus } from "./lib/api";
import { assembleEpisode, useWorkbenchStore } from "./store/useWorkbenchStore";

export default function App() {
  const [importOpen, setImportOpen] = useState(false);

  const toast = useWorkbenchStore((s) => s.toast);
  const busyLabel = useWorkbenchStore((s) => s.busyLabel);
  const clearToast = useWorkbenchStore((s) => s.clearToast);
  const setToolchain = useWorkbenchStore((s) => s.setToolchain);

  useEffect(() => {
    getToolchainStatus()
      .then(setToolchain)
      .catch(() => {});
  }, [setToolchain]);

  // Auto-dismiss toast after 4.5s
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clearToast, 4500);
    return () => clearTimeout(t);
  }, [toast, clearToast]);

  // Global keyboard shortcuts (Space, ArrowLeft/Right, 1-9 take switch, Cmd+Z)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const state = useWorkbenchStore.getState();

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) state.redo();
        else state.undo();
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        state.setIsPlaying(!state.isPlaying);
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const assembled = assembleEpisode(state.project);
        const idx = assembled.findIndex((s) => s.shot_id === state.selectedShotId);
        const nextIdx = e.key === "ArrowLeft" ? idx - 1 : idx + 1;
        if (assembled[nextIdx]) {
          state.selectShot(assembled[nextIdx].shot_id, true);
        }
        return;
      }

      // 1..9 quick switch picture take for selected shot
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key >= "1" && e.key <= "9") {
        const takeIdx = Number(e.key) - 1;
        const ep =
          state.project.episodes.find((epItem) => epItem.id === state.project.active_episode_id) ??
          state.project.episodes[0];
        if (!ep || !state.selectedShotId) return;
        for (const sc of ep.scenes) {
          const shot = sc.shots.find((s) => s.id === state.selectedShotId);
          if (shot && shot.picture_takes[takeIdx]) {
            e.preventDefault();
            state.activateTake(shot.id, "picture", shot.picture_takes[takeIdx].id);
            return;
          }
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col bg-surface-950 text-slate-100 overflow-hidden">
      <TopBar onOpenImportModal={() => setImportOpen(true)} />

      {/* Main 3-column director workbench + bottom rough timeline */}
      <div className="flex-1 flex min-h-0">
        <ScriptSidebar />
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <PreviewStage />
          <RoughTimeline />
        </div>
        <VersionPool />
      </div>

      <ImportScriptModal open={importOpen} onClose={() => setImportOpen(false)} />

      {/* Busy overlay */}
      {busyLabel && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-surface-800 border border-indigo-500/50 shadow-xl flex items-center gap-2 text-xs text-slate-100">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
          {busyLabel}
        </div>
      )}

      {/* Toast notification */}
      {toast && (
        <div
          className={`fixed top-14 right-4 z-50 max-w-md px-3.5 py-2.5 rounded-lg border shadow-2xl text-xs flex items-start gap-2 ${
            toast.type === "error"
              ? "bg-rose-950/95 border-rose-500/50 text-rose-100"
              : toast.type === "success"
              ? "bg-emerald-950/95 border-emerald-500/50 text-emerald-100"
              : "bg-surface-800/95 border-surface-600 text-slate-100"
          }`}
        >
          <span className="flex-1 leading-relaxed">{toast.text}</span>
          <button onClick={clearToast} className="text-slate-400 hover:text-white shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
