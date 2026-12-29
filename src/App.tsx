import { useMacMenu } from "./components/useMacMenu";
import { macDesktop, menuOwnsKey } from "./lib/menuKeys";
import { useDirectorReview, ReviewPanel, ReviewEditor } from "./components/DirectorReview";
import { importMusicMedia, importShotMedia, useShotDrop } from "./lib/drop";
import { studioModes } from "./lib/layout";
import { editActions, editingKey } from "./lib/editActions";
import { CommandPalette } from "./components/CommandPalette";
import { seekTo } from "./lib/monitor";
import { type WorkbenchCommand, runWorkbenchCommand, useWorkbenchCommands } from "./lib/commands";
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
import { useWorkbenchStore } from "./store/useWorkbenchStore";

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
  // Keep the active tool mounted when a sheet closes. Its timeline button
  // reflects visibility, so the next click can reopen it in one step.
  const inspectorVisible = layout.geometry.inspector.visible;
  const transcriptVisible = transcriptOpen && inspectorVisible && !review.open;
  const toggleTranscript = () => {
    if (review.open) review.setOpen(false);
    if (!transcriptVisible) layout.reveal("inspector");
    setTranscriptOpen(!transcriptVisible);
  };
  const addReview = review.add;
  const [palette, setPalette] = useState<"all" | "keys" | null>(null);
  const openPalette = (mode: "all" | "keys") => {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel || hasBlockingModal()) return;
    if (state.isPlaying || state.loopRange) state.setIsPlaying(false);
    setPalette(mode);
  };
  const addMedia = (slot: "picture" | "voice") => {
    const id = useWorkbenchStore.getState().selectedShotId;
    if (id) void importShotMedia(id, slot);
  };
  useWorkbenchCommands({
    ...editActions,
    palette: () => openPalette("all"),
    shortcuts: () => openPalette("keys"),
    "review-note": addReview,
    "review-list": () => review.setOpen(true),
    transcript: () => {
      review.setOpen(false);
      layout.reveal("inspector");
      setTranscriptOpen(true);
    },
    "add-picture": () => addMedia("picture"),
    "add-voice": () => addMedia("voice"),
    "add-music": () => void importMusicMedia(),
    "toggle-sidebar": () => layout.toggle("sidebar"),
    "toggle-inspector": () => layout.toggle("inspector"),
    "toggle-timeline": () => layout.toggle("timeline"),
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
  function runAction(id: WorkbenchCommand | number) {
    // Restore focus and mount the actual destination before invoking its command.
    // Stay inside this click/keydown so native file pickers keep user activation.
    flushSync(() => {
      setPalette(null);
      if (typeof id === "number") {
        layout.dismiss();
        return;
      }
      const inspector = ["picture", "voice", "script", "source", "note", "compare"].includes(id);
      const sidebar = ["locate-shot", "search-shots", "episode-cuts"].includes(id);
      const timeline = ["zoom-fit", "zoom-in", "zoom-out", "snap"].includes(id);
      if (
        inspector ||
        sidebar ||
        timeline ||
        id.startsWith("toggle-") ||
        ["workspace-reset", "review-list", "transcript"].includes(id)
      )
        window.dispatchEvent(new Event("vedia:leave-cinema"));
      if (inspector) {
        review.setOpen(false);
        setTranscriptOpen(false);
        layout.reveal("inspector");
      } else if (sidebar) layout.reveal("sidebar");
      else if (timeline) layout.reveal("timeline");
      else if (!id.startsWith("toggle-")) layout.dismiss();
    });
    if (typeof id === "number") seekTo(id);
    else if (!runWorkbenchCommand(id))
      useWorkbenchStore.getState().showToast("info", "当前视图无法使用这个操作。");
  }
  useMacMenu(layout, runAction);
  useEffect(() => {
    function onWorkspaceKey(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        menuOwnsKey(e) ||
        e.isComposing ||
        importOpen ||
        useWorkbenchStore.getState().busyLabel ||
        hasBlockingModal() ||
        document.querySelector('[role="menu"]')
      )
        return;
      const typing =
        e.target instanceof Element &&
        e.target.closest('textarea,input,select,[role="textbox"],[contenteditable=true]');
      const keys =
        !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "?" || (e.shiftKey && e.code === "Slash"));
      const search = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyK";
      if (!typing && (keys || search)) {
        e.preventDefault();
        if (!e.repeat) openPalette(keys ? "keys" : "all");
        return;
      }
      if (!e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey && e.shiftKey && !typing) {
        const workspace = studioModes[["Digit1", "Digit2", "Digit3"].indexOf(e.code)];
        if (workspace) {
          e.preventDefault();
          layout.changeMode(workspace);
          return;
        }
      }
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey) return;
      if (macDesktop() && e.metaKey && !e.altKey && e.code === "KeyN") {
        e.preventDefault();
        if (!e.repeat) runWorkbenchCommand("project-new");
        return;
      }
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
        menuOwnsKey(e) ||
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
        if (e.shiftKey) editActions.redo();
        else editActions.undo();
        return;
      }
      if (target?.matches("input,select")) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyX") {
        e.preventDefault();
        editActions["mark-clear"]();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === "KeyD") {
        e.preventDefault();
        if (!e.repeat) editActions.duplicate();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === "KeyN") {
        e.preventDefault();
        if (!e.repeat) addReview();
        return;
      }
      const action = editingKey(e);
      if (action) {
        e.preventDefault();
        if (layout.drawer && (action === "trim-start" || action === "trim-end")) {
          if (!e.repeat) state.showToast("info", "请先按 Esc 收起面板，确认播放头位置后再裁剪。");
          return;
        }
        if (
          !e.repeat ||
          [
            "previous-shot",
            "next-shot",
            "previous-frame",
            "next-frame",
            "back-ten",
            "skip-ten",
            "go-start",
            "go-end",
          ].includes(action)
        ) {
          const changed = editActions[action]();
          if (changed && action.startsWith("take-") && layout.drawer) layout.dismiss();
        }
        return;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [importOpen, addReview, layout.drawer, layout.dismiss]);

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
        <main aria-label="画面预览" className="vd-monitor-area">
          <SplitHandle panel="sidebar" layout={layout} />
          <div className="vd-viewer">
            <PreviewStage
              review={layout.mode === "review"}
              fullTimeline={layout.geometry.timeline.visible}
              revealShot={() => showSidebar("locate-shot")}
            />
            {!layout.drawer && <Notices />}
          </div>
          <SplitHandle panel="inspector" layout={layout} />
          <SplitHandle panel="timeline" layout={layout} />
        </main>
        <WorkspacePanel panel="inspector" layout={layout}>
          {review.open ? (
            <ReviewPanel review={review} />
          ) : transcriptOpen ? (
            <TranscriptPanel close={() => setTranscriptOpen(false)} />
          ) : (
            <VersionPool
              selecting={layout.mode === "select"}
              onChoose={layout.drawer === "inspector" ? layout.dismiss : undefined}
            />
          )}
        </WorkspacePanel>
      </div>
      <WorkspacePanel panel="timeline" layout={layout}>
        <RoughTimeline
          review={{ ...review, open: review.open && inspectorVisible }}
          transcriptOpen={transcriptVisible}
          toggleTranscript={toggleTranscript}
        />
      </WorkspacePanel>
      {layout.mode === "select" && !layout.geometry.timeline.visible && (
        <ShotReel tools={() => layout.reveal("timeline")} />
      )}
      {layout.drawer && <div aria-hidden="true" className="vd-drawer-shade" onClick={layout.dismiss} />}
      {review.editing && <ReviewEditor item={review.editing} review={review} />}
      <ImportScriptModal open={importOpen} onClose={() => setImportOpen(false)} />

      {palette && (
        <CommandPalette
          layout={layout}
          shortcuts={palette === "keys"}
          run={runAction}
          close={() => setPalette(null)}
        />
      )}
      <ShotDeletion />
    </div>
  );
}
