import { useDirectorReview, ReviewPanel, ReviewEditor } from "./components/DirectorReview";
import { useShotDrop } from "./lib/drop";
import { studioModes } from "./lib/layout";
import { frameUs } from "./lib/time";
import { seekTo, seekFrames, seekShot, togglePlayback } from "./lib/monitor";
import { requestDeleteShots, runWorkbenchCommand, useWorkbenchCommands } from "./lib/commands";
import { ShotDeletion } from "./components/ShotDeletion";
import { Notices } from "./components/Notices";
import { hasBlockingModal } from "./components/Modal";
import { useEffect, useState } from "react";
import { ImportScriptModal } from "./components/ImportScriptModal";
import { PreviewStage } from "./components/PreviewStage";
import { RoughTimeline } from "./components/RoughTimeline";
import { ShotReel } from "./components/ShotReel";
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
  useWorkbenchCommands({
    "workspace-cut": () => layout.changeMode("cut"),
    "workspace-select": () => layout.changeMode("select"),
    "workspace-review": () => layout.changeMode("review"),
    "workspace-reset": layout.reset,
  });
  useEffect(() => {
    // A fresh workspace starts on its own tool. Detailed notes and transcript
    // filters remain available when opening the supporting inspector again.
    if (layout.mode === "select") {
      review.setOpen(false);
      setTranscriptOpen(false);
    }
  }, [layout.mode]);
  const [importOpen, setImportOpen] = useState(false);

  const busyLabel = useWorkbenchStore((s) => s.busyLabel);
  useShotDrop(!importOpen && !busyLabel);
  const setToolchain = useWorkbenchStore((s) => s.setToolchain);

  useEffect(() => {
    getToolchainStatus()
      .then(setToolchain)
      .catch(() => {});
  }, [setToolchain]);

  function showSidebar(locate: "locate-shot" | "search-shots") {
    flushSync(() => {
      window.dispatchEvent(new Event("vedia:leave-cinema"));
      layout.reveal("sidebar");
    });
    runWorkbenchCommand(locate);
  }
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
      if (
        !e.repeat &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        e.shiftKey &&
        !(
          e.target instanceof Element &&
          e.target.closest("textarea,input,select,[contenteditable=true]")
        )
      ) {
        const workspace = studioModes[["Digit1", "Digit2", "Digit3"].indexOf(e.code)];
        if (workspace) {
          e.preventDefault();
          layout.changeMode(workspace);
          return;
        }
      }
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return;
      if (!e.altKey && (e.code === "KeyE" || e.code === "KeyO")) {
        e.preventDefault();
        if (!e.repeat) runWorkbenchCommand(e.code === "KeyE" ? "export-video" : "project-open");
        return;
      }
      if (e.code === "KeyF" && !e.altKey) {
        e.preventDefault();
        if (e.repeat) return;
        showSidebar("search-shots");
      } else if (e.altKey && ["Digit0", "Digit1", "Digit2", "Digit3"].includes(e.code)) {
        e.preventDefault();
        if (e.repeat) return;
        window.dispatchEvent(new Event("vedia:leave-cinema"));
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
      const target = e.target instanceof HTMLElement ? e.target : null;
      const state = useWorkbenchStore.getState();
      if (state.busyLabel) return;
      const textField =
        target?.isContentEditable ||
        target?.matches(
          "textarea, input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=button])",
        );
      if (textField) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) state.redo();
        else state.undo();
        return;
      }
      if (target?.matches("input,select")) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyX") {
        e.preventDefault();
        state.setMark("clear");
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
        e.preventDefault();
        togglePlayback();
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
          if (e.code === "Home" || e.code === "End") seekTo(e.code === "Home" ? 0 : total);
          else seekFrames((e.shiftKey ? 10 : 1) * (e.code === "Comma" ? -1 : 1));
        }
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        seekShot(e.key === "ArrowLeft" ? -1 : 1, "selection");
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
      data-mode={layout.mode}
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
          <PreviewStage
            review={layout.mode === "review"}
            fullTimeline={layout.geometry.timeline.visible}
            revealShot={() => showSidebar("locate-shot")}
          />
        </main>
        <SplitHandle panel="inspector" layout={layout} />
        <WorkspacePanel panel="inspector" layout={layout}>
          {review.open ? (
            <ReviewPanel review={review} />
          ) : transcriptOpen ? (
            <TranscriptPanel close={() => setTranscriptOpen(false)} />
          ) : (
            <VersionPool selecting={layout.mode === "select"} />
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
      {layout.mode === "select" && !layout.geometry.timeline.visible && (
        <ShotReel tools={() => layout.reveal("timeline")} />
      )}
      {layout.drawer && <div aria-hidden="true" className="vd-drawer-shade" onClick={layout.dismiss} />}
      {review.editing && <ReviewEditor item={review.editing} review={review} />}
      <ImportScriptModal open={importOpen} onClose={() => setImportOpen(false)} />

      <ShotDeletion />
      <Notices />
    </div>
  );
}
