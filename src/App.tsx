import { useDirectorReview, ReviewPanel, ReviewEditor } from "./components/DirectorReview";
import { useShotDrop } from "./lib/drop";
import { frameUs, nearestFrame } from "./lib/time";
import { requestDeleteShots, runWorkbenchCommand } from "./lib/commands";
import { ShotDeletion } from "./components/ShotDeletion";
import { Notices } from "./components/Notices";
import { hasBlockingModal } from "./components/Modal";
import { useEffect, useState } from "react";
import { ImportScriptModal } from "./components/ImportScriptModal";
import { PreviewStage } from "./components/PreviewStage";
import { RoughTimeline } from "./components/RoughTimeline";
import { ScriptSidebar } from "./components/ScriptSidebar";
import { TopBar } from "./components/TopBar";
import { TranscriptPanel } from "./components/TranscriptPanel";
import { VersionPool } from "./components/VersionPool";
import { getToolchainStatus } from "./lib/api";
import { assembleEpisode, useWorkbenchStore } from "./store/useWorkbenchStore";

import { WorkspacePanel } from "./components/WorkspacePanel";
import { SplitHandle } from "./components/SplitHandle";
import { useWorkspaceLayout } from "./components/useWorkspaceLayout";
import { flushSync } from "react-dom";
import "./styles/workspace.css";

export default function App() {
  const layout = useWorkspaceLayout();
  const review = useDirectorReview(() => layout.reveal("inspector"));
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  useEffect(() => {
    if (review.open) setTranscriptOpen(false);
  }, [review.open]);
  const toggleTranscript = () => {
    if (review.open) review.setOpen(false);
    if (!transcriptOpen) layout.reveal("inspector");
    setTranscriptOpen((value) => !value);
  };
  const addReview = review.add;
  const [importOpen, setImportOpen] = useState(false);

  const busyLabel = useWorkbenchStore((s) => s.busyLabel);
  useShotDrop(!importOpen && !busyLabel);
  const setToolchain = useWorkbenchStore((s) => s.setToolchain);

  useEffect(() => {
    getToolchainStatus()
      .then(setToolchain)
      .catch(() => {});
  }, [setToolchain]);

  useEffect(() => {
    function onWorkspaceKey(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        importOpen ||
        useWorkbenchStore.getState().busyLabel ||
        hasBlockingModal() ||
        document.querySelector('[role="menu"]')
      )
        return;
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return;
      if (!e.altKey && (e.code === "KeyE" || e.code === "KeyO")) {
        e.preventDefault();
        if (!e.repeat) runWorkbenchCommand(e.code === "KeyE" ? "export-mp4" : "project-open");
        return;
      }
      if (e.code === "KeyF" && !e.altKey) {
        e.preventDefault();
        if (e.repeat) return;
        flushSync(() => layout.reveal("sidebar"));
        runWorkbenchCommand("search-shots");
      } else if (e.altKey && ["Digit0", "Digit1", "Digit2", "Digit3"].includes(e.code)) {
        e.preventDefault();
        if (e.repeat) return;
        if (e.code === "Digit0") layout.reset();
        else
          layout.toggle(
            e.code === "Digit1" ? "sidebar" : e.code === "Digit2" ? "inspector" : "timeline",
          );
      }
    }
    window.addEventListener("keydown", onWorkspaceKey, true);
    return () => window.removeEventListener("keydown", onWorkspaceKey, true);
  });

  // Global keyboard shortcuts (Space, ArrowLeft/Right, 1-9 take switch, Cmd+Z)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        importOpen ||
        e.isComposing ||
        e.defaultPrevented ||
        hasBlockingModal() ||
        document.querySelector('[role="menu"]')
      )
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

      if (state.busyLabel) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyX") {
        e.preventDefault();
        state.setMark("clear");
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) state.redo();
        else state.undo();
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === "KeyD") {
        e.preventDefault();
        if (!e.repeat) state.duplicateShots(state.selectedShotIds);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!e.shiftKey && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        if (!e.repeat) requestDeleteShots(state.selectedShotIds);
        return;
      }
      if (!e.shiftKey && ["KeyJ", "KeyK", "KeyL", "KeyI", "KeyO"].includes(e.code)) {
        e.preventDefault();
        if (e.repeat) return;
        if (e.code === "KeyK") state.setIsPlaying(false);
        else if (e.code === "KeyI" || e.code === "KeyO")
          state.setMark(e.code === "KeyI" ? "in" : "out");
        else state.shuttle(e.code === "KeyJ" ? -1 : 1);
        return;
      }
      if (e.shiftKey && e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) state.playMarked();
        return;
      }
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
            left ? { trim_in_us: take.trim_in_us + offset } : { trim_out_us: take.trim_in_us + end },
          );
          state.selectShot(shot.shot_id, left);
        } else {
          const step = (e.shiftKey ? 10 : 1) * (e.code === "Comma" ? -1 : 1);
          const us =
            e.code === "Home"
              ? 0
              : e.code === "End"
                ? total
                : Math.min(total, Math.max(0, Math.round((nearestFrame(t, frame) + step) * frame)));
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
  }, [importOpen, addReview]);

  return (
    <div
      onBlurCapture={useWorkbenchStore.getState().finishEditing}
      onPointerUpCapture={useWorkbenchStore.getState().finishEditing}
      className="vd-workspace"
      style={layout.style}
    >
      <TopBar
        layout={layout}
        inspect={(item) => review.jump(item, true)}
        onOpenImportModal={() => setImportOpen(true)}
      />

      <div className="vd-upper">
        <WorkspacePanel panel="sidebar" layout={layout}>
          <ScriptSidebar />
        </WorkspacePanel>
        <SplitHandle panel="sidebar" layout={layout} />
        <main aria-label="画面预览" className="vd-viewer">
          <PreviewStage />
        </main>
        <SplitHandle panel="inspector" layout={layout} />
        <WorkspacePanel panel="inspector" layout={layout}>
          {review.open ? (
            <ReviewPanel review={review} />
          ) : transcriptOpen ? (
            <TranscriptPanel close={() => setTranscriptOpen(false)} />
          ) : (
            <VersionPool />
          )}
        </WorkspacePanel>
      </div>
      <SplitHandle panel="timeline" layout={layout} />
      <WorkspacePanel panel="timeline" layout={layout}>
        <RoughTimeline
          review={review}
          transcriptOpen={transcriptOpen}
          toggleTranscript={toggleTranscript}
        />
      </WorkspacePanel>
      {layout.drawer && <div aria-hidden="true" className="vd-drawer-shade" onClick={layout.dismiss} />}
      {review.editing && <ReviewEditor item={review.editing} review={review} />}
      <ImportScriptModal open={importOpen} onClose={() => setImportOpen(false)} />

      <ShotDeletion />
      <Notices />
    </div>
  );
}
