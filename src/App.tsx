import { useDirectorReview, ReviewPanel, ReviewEditor } from "./components/DirectorReview";
import { useShotDrop } from "./lib/drop";
import { frameUs } from "./lib/time";
import { Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { BatchImportModal } from "./components/BatchImportModal";
import { ImportScriptModal } from "./components/ImportScriptModal";
import { MediaBin } from "./components/MediaBin";
import { PreviewStage } from "./components/PreviewStage";
import { RelinkDialog } from "./components/RelinkDialog";
import { RoughTimeline } from "./components/RoughTimeline";
import { ScriptSidebar } from "./components/ScriptSidebar";
import { TopBar } from "./components/TopBar";
import { VersionPool } from "./components/VersionPool";
import { checkMissingAssets, getToolchainStatus } from "./lib/api";
import { assembleEpisode, useWorkbenchStore } from "./store/useWorkbenchStore";

export default function App() {
  const review = useDirectorReview();
  const addReview = review.add;
  const [importOpen, setImportOpen] = useState(false);
  const [binOpen, setBinOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [relinkOpen, setRelinkOpen] = useState(false);
  const [relinkAssetId, setRelinkAssetId] = useState<string | null>(null);

  const toast = useWorkbenchStore((s) => s.toast);
  const busyLabel = useWorkbenchStore((s) => s.busyLabel);
  const project = useWorkbenchStore((s) => s.project);
  const setMissingAssetIds = useWorkbenchStore((s) => s.setMissingAssetIds);
  useShotDrop(!importOpen && !batchOpen && !relinkOpen && !busyLabel);
  const clearToast = useWorkbenchStore((s) => s.clearToast);
  const setToolchain = useWorkbenchStore((s) => s.setToolchain);

  useEffect(() => {
    getToolchainStatus()
      .then(setToolchain)
      .catch(() => {});
  }, [setToolchain]);

  useEffect(() => {
    let active = true;
    checkMissingAssets(project)
      .then((ids) => {
        if (active) setMissingAssetIds(ids);
      })
      .catch(() => {
        if (active) setMissingAssetIds([]);
      });
    return () => {
      active = false;
    };
  }, [project, setMissingAssetIds]);

  // Auto-dismiss toast after 4.5s
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clearToast, 4500);
    return () => clearTimeout(t);
  }, [toast, clearToast]);

  // Global keyboard shortcuts (Space, ArrowLeft/Right, 1-9 take switch, Cmd+Z)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (importOpen || batchOpen || relinkOpen || e.isComposing || document.querySelector("dialog[open]"))
        return;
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

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === "KeyN") {
        e.preventDefault();
        if (!e.repeat) addReview();
        return;
      }
      if (e.code === "Space") {
        if (e.repeat) return;
        const total = assembleEpisode(state.project).reduce((n, s) => n + s.duration_us, 0);
        if (!state.isPlaying && state.playheadUs >= total) state.setPlayheadUs(0);
        e.preventDefault();
        state.setIsPlaying(!state.isPlaying);
        return;
      }

      if (["Comma", "Period", "KeyQ", "KeyW", "Home", "End"].includes(e.code)) {
        e.preventDefault();
        const shots = assembleEpisode(state.project);
        const total = shots.reduce((n, s) => n + s.duration_us, 0);
        const frame = frameUs(state.project.settings.fps);
        const t = state.playheadUs;
        const shot = shots.find((s) => t < s.timeline_start_us + s.duration_us);
        state.setIsPlaying(false);
        if (e.code === "KeyQ" || e.code === "KeyW") {
          if (!shot?.picture_take || e.repeat) return;
          const take = shot.picture_take;
          const offset = t - shot.timeline_start_us;
          const left = e.code === "KeyQ";
          const end = Math.min(shot.duration_us, offset + Math.round(frame));
          if ((left ? shot.duration_us - offset : end) < 100000) {
            state.showToast("info", "请至少保留 0.1 秒画面");
            return;
          }
          state.updateTake(
            shot.shot_id,
            "picture",
            take.id,
            left
              ? { trim_in_us: take.trim_in_us + offset }
              : { trim_out_us: take.trim_in_us + end },
          );
          state.selectShot(shot.shot_id, left);
        } else {
          const step = (e.shiftKey ? 10 : 1) * (e.code === "Comma" ? -1 : 1);
          const us =
            e.code === "Home"
              ? 0
              : e.code === "End"
                ? total
                : Math.min(total, Math.max(0, Math.round(t + frame * step)));
          const next =
            shots.find((s) => us < s.timeline_start_us + s.duration_us) ?? shots[shots.length - 1];
          if (next) state.selectShot(next.shot_id, false);
          state.setPlayheadUs(us);
        }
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
  }, [importOpen, batchOpen, relinkOpen, addReview]);

  return (
    <div
      onBlurCapture={useWorkbenchStore.getState().finishEditing}
      onPointerUpCapture={useWorkbenchStore.getState().finishEditing}
      className="h-screen w-screen flex flex-col bg-surface-950 text-slate-100 overflow-hidden"
    >
      <TopBar
        inspect={(item) => review.jump(item, true)}
        onOpenImportModal={() => setImportOpen(true)}
        binOpen={binOpen}
        onToggleBin={() => setBinOpen((open) => !open)}
        onOpenBatchImport={() => setBatchOpen(true)}
      />

      {/* Main 3-column director workbench + bottom rough timeline */}
      <div className="flex-1 flex min-h-0">
        <ScriptSidebar />
        {binOpen && (
          <MediaBin
            onBatchImport={() => setBatchOpen(true)}
            onRelink={(assetId) => {
              setRelinkAssetId(assetId ?? null);
              setRelinkOpen(true);
            }}
          />
        )}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <PreviewStage />
        </div>
        {review.open ? <ReviewPanel review={review} /> : <VersionPool />}
      </div>

      <RoughTimeline review={review} />
      {review.editing && <ReviewEditor item={review.editing} review={review} />}
      <ImportScriptModal open={importOpen} onClose={() => setImportOpen(false)} />
      <BatchImportModal open={batchOpen} onClose={() => setBatchOpen(false)} />
      <RelinkDialog
        open={relinkOpen}
        assetId={relinkAssetId}
        onClose={() => {
          setRelinkOpen(false);
          setRelinkAssetId(null);
        }}
      />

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
