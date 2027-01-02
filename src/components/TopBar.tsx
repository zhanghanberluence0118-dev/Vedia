import type { Panel as ProjectPanel } from "./ProjectMenu";
import type { WorkspaceLayout } from "./useWorkspaceLayout";
import { openArchive } from "./openArchive";
import { isArchiveCancel } from "../lib/nativeArchive";
import { finishDocumentInput, useDocumentInput } from "../lib/documentInput";
import { menuOwnsKey } from "../lib/menuKeys";
import { useIncomingDocument } from "./useIncomingDocument";
import type { DocumentSource } from "../lib/documentDrop";
import { useBrowserTransfer } from "./useBrowserTransfer";
import { offlineIds } from "../lib/projectMedia";
import { PicturePaste } from "./PicturePaste";
import { DocumentBar } from "./DocumentBar";
import { useWorkbenchCommands } from "../lib/commands";
import type { ReviewItem } from "../lib/director";
import { RenderProgress } from "./RenderProgress";
import { useState, useEffect, useRef } from "react";
import { openExampleProject, initialExample, exampleNames, type ExampleId } from "../lib/example";
import type { DeliveryFormat, Deliver } from "../lib/delivery";
import { useReviewDelivery } from "./useReviewDelivery";
import { DeferredDialog } from "./DeferredDialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm } from "@tauri-apps/plugin-dialog";
import {
  errorMessage,
  isTauriEnv,
  exportDocumentDialog,
  exportFcpxmlDialog,
  exportJianyingDialog,
  exportMp4Dialog,
  openProjectDialog,
  saveProjectDialog,
} from "../lib/api";
import { flushSync } from "react-dom";
import type { Draft } from "../lib/recovery";
import { useProjectSession } from "./ProjectSession";
import { isStarter } from "../lib/formats";
import type { Project } from "../types/vedia";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

const loadReview = () => import("./ExportReview");
const loadSheet = () => import("./ContactSheet");
const loadHome = () => import("./ProjectMenu");
const loadQc = () => import("./QcPanel");
const loadTemplate = () => import("./EpisodeTemplateDialog");
const loadRename = () => import("./ShotRenameDialog");
const loadSources = () => import("./MediaSourcesDialog");

interface TopBarProps {
  layout: WorkspaceLayout;
  inspect: (item: ReviewItem) => void;
  onOpenImportModal: () => void;
}

export function TopBar({ layout, onOpenImportModal, inspect }: TopBarProps) {
  const [job, setJob] = useState<{ id: string; percent: number } | null>(null);
  const [sheet, setSheet] = useState<{ project: Project; documentSerial: number } | null>(null);
  const closeSheet = () => setSheet(null);
  const [review, setReview] = useState<DeliveryFormat | null>(null);
  const [qcOpen, setQcOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const web = useReviewDelivery();
  const project = useWorkbenchStore((s) => s.project);
  const saved = useWorkbenchStore((s) => s.savedProject);
  const [menu, setMenu] = useState<boolean | ProjectPanel>(false);
  const dirty = saved !== project;
  const transfer = useBrowserTransfer();
  useDocumentInput(!isTauriEnv());
  const { recovery, confirmReplace, replace: replaceDocument } = useProjectSession();
  const hasRecovery = recovery.drafts.length > 0;
  const showPanel = (panel: true | ProjectPanel) => {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel) return;
    state.setIsPlaying(false);
    if (state.toast?.type === "error") state.clearToast();
    setMenu(panel);
  };
  const showMenu = () => showPanel(true);
  const closeHome = () => setMenu(false);
  useEffect(() => {
    const title = project.name.trim() || "未命名工程";
    document.title = (dirty ? "● " : "") + title + " · Vedia";
    if (!isTauriEnv()) return;
    const timer = window.setTimeout(() => {
      void getCurrentWindow()
        .setTitle(title + (dirty ? " — 已编辑" : ""))
        .catch(() => {});
    }, 160);
    return () => window.clearTimeout(timer);
  }, [project.name, dirty]);

  const projectPath = useWorkbenchStore((s) => s.projectPath);
  const busyLabel = useWorkbenchStore((s) => s.busyLabel);

  const loadProject = useWorkbenchStore((s) => s.loadProject);
  const markSaved = useWorkbenchStore((s) => s.markSaved);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const setBusy = useWorkbenchStore((s) => s.setBusy);

  useEffect(() => {
    if (hasRecovery && !isStarter(useWorkbenchStore.getState().project))
      showToast("info", "有未保存的本机草稿，可从左上角的工程菜单恢复。");
  }, [hasRecovery, showToast]);
  useEffect(() => {
    if (recovery.failed) showToast("error", "本机恢复草稿不可用，请及时手动保存。");
  }, [recovery.failed, showToast]);

  useEffect(() => {
    if (!isTauriEnv()) return;
    let prompting = false;
    let current = true;
    const subscription = getCurrentWindow().onCloseRequested(async (event) => {
      const state = current && !prompting ? finishDocumentInput() : undefined;
      if (!state) {
        event.preventDefault();
        return;
      }
      if (state.project === state.savedProject) return;
      prompting = true;
      try {
        if (
          !(await confirm("本次修改尚未保存，仍要关闭工程吗？", {
            title: "关闭 Vedia",
            kind: "warning",
            okLabel: "放弃修改",
            cancelLabel: "返回编辑",
          }))
        )
          event.preventDefault();
        else if (
          !current ||
          useWorkbenchStore.getState().project !== state.project ||
          useWorkbenchStore.getState().busyLabel
        )
          event.preventDefault();
        else {
          await recovery.discard();
          if (useWorkbenchStore.getState().project !== state.project) event.preventDefault();
        }
      } catch {
        event.preventDefault();
      } finally {
        prompting = false;
      }
    });
    return () => {
      current = false;
      void subscription.then((stop) => stop());
    };
  }, [recovery.session]);

  const replace = async (draft?: Draft) => {
    if (await replaceDocument(draft)) setMenu(false);
  };
  const openExample = async (id: ExampleId = "last-train") => {
    const state = finishDocumentInput();
    if (!state) return;
    state.setIsPlaying(false);
    try {
      if (!(await confirmReplace())) return;
      setMenu(false);
      setBusy("正在打开《" + exampleNames[id] + "》…");
      const next = await openExampleProject(id);
      if (useWorkbenchStore.getState().project !== state.project) {
        showToast("info", "工程有新修改，已停止打开示例。");
        return;
      }
      recovery.switchDocument();
      loadProject(next, null);
    } catch (err) {
      showToast("error", "示例打开失败。" + errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const began = useRef(false);
  useEffect(() => {
    if (began.current) return;
    began.current = true;
    const sample = initialExample();
    if (!isTauriEnv() && sample) void openExample(sample);
  }, []);
  const handleOpen = async (source?: DocumentSource) => {
    const state = finishDocumentInput();
    if (!state) return;
    const changed = () => {
      const now = useWorkbenchStore.getState();
      return state.project !== now.project || state.documentSerial !== now.documentSerial;
    };
    state.setIsPlaying(false);
    let nativePicker = false;
    try {
      if (!isTauriEnv()) {
        // Open the file picker in the originating gesture. Only ask about
        // replacing an edit once a valid package is ready to be adopted.
        if (typeof source === "string") return;
        const next = await transfer.open(source);
        if (!next) return;
        let adopted = false;
        try {
          if (changed()) {
            showToast("info", "工程有新修改，已停止打开文件。");
            return;
          }
          if (!(await confirmReplace())) return;
          if (changed()) return;
          const offline = offlineIds(next.project).length;
          recovery.switchDocument();
          loadProject(next.project, null);
          adopted = true;
          if (offline)
            showToast("info", "已打开工程，" + offline + " 项素材需要在素材管理中重新连接。");
          else showToast("success", "已打开「" + next.project.name + "」");
        } finally {
          if (!adopted) next.release();
        }
        return;
      }
      if (source !== undefined && typeof source !== "string") return;
      if (!(await confirmReplace())) return;
      if (changed()) {
        showToast("info", "工程有新修改，已停止打开文件。");
        return;
      }
      nativePicker = true;
      setBusy("正在打开工程…");
      const res = await openProjectDialog(openArchive, source);
      if (!res) return;
      if (changed()) {
        showToast("info", "工程有新修改，已停止打开文件。");
        return;
      }
      recovery.switchDocument();
      loadProject(res.project, res.path);
      showToast("success", "已打开「" + res.project.name + "」");
    } catch (err) {
      if (isArchiveCancel(err)) showToast("info", "已取消打开，当前工程保持不变。");
      else showToast("error", "打开失败。" + errorMessage(err));
    } finally {
      if (nativePicker) setBusy(null);
    }
  };

  useIncomingDocument(handleOpen);

  const handleSave = async (asCopy = false) => {
    const state = finishDocumentInput();
    if (!state) return;
    const snapshot = state.project;
    const native = isTauriEnv();
    try {
      if (!native) {
        const file = await transfer.save(snapshot);
        if (!file) return;
        if (useWorkbenchStore.getState().project !== snapshot) {
          showToast("info", "已开始下载先前版本，最新修改尚未保存。");
          return;
        }
        // A browser download has no completion callback. Keep recovery and
        // the dirty flag until the editor confirms they received this copy.
        showToast(
          "info",
          "已开始下载「" + file + "」",
          snapshot !== state.savedProject
            ? {
                project: snapshot,
                label: "已收到文件",
                run: () => markSaved(snapshot, null),
              }
            : undefined,
        );
        return;
      }
      setBusy("正在保存工程…");
      const res = await saveProjectDialog(snapshot, asCopy ? null : state.projectPath);
      if (res) {
        if (useWorkbenchStore.getState().project !== snapshot) {
          showToast("info", "已保存先前版本，最新修改尚未保存。");
          return;
        }
        markSaved(snapshot, res.path);
        showToast("success", "已保存到 " + res.path);
      }
    } catch (err) {
      showToast("error", "保存失败。" + errorMessage(err));
    } finally {
      if (native) setBusy(null);
    }
  };

  useEffect(() => {
    function save(e: KeyboardEvent) {
      if (!menuOwnsKey(e) && (e.metaKey || e.ctrlKey) && e.code === "KeyS") {
        e.preventDefault();
        if (
          !e.isComposing &&
          !busyLabel &&
          !review &&
          !e.repeat &&
          !document.querySelector("dialog[open]:not([data-workbench-drawer])")
        )
          void handleSave(e.shiftKey);
      }
    }
    window.addEventListener("keydown", save);
    return () => window.removeEventListener("keydown", save);
  });

  const deliver = async (kind: "csv" | "srt") => {
    const state = finishDocumentInput();
    if (!state) return;
    setMenu(false);
    setBusy("正在导出本集文档…");
    try {
      const path = await exportDocumentDialog(state.project, kind);
      if (path) showToast("success", "已导出到 " + path);
    } catch (err) {
      showToast("error", "导出失败：" + errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleExportMp4 = async (output: Project, range?: { startUs: number; endUs: number }) => {
    try {
      setBusy("正在导出 H.264 MP4...");
      const res = await exportMp4Dialog(output, setJob, range);
      if (res) {
        showToast(
          "success",
          `MP4 导出成功（${res.encoder_used}）→ ${res.output_path}${res.srt_path ? ` · 字幕 ${res.srt_path}` : ""}`,
        );
      }
    } catch (err: unknown) {
      if (err && typeof err === "object" && "code" in err && err.code === "cancelled") {
        showToast("info", errorMessage(err));
        return;
      }
      const msg =
        typeof err === "object" && err && "message" in err
          ? (err as { message: string }).message
          : errorMessage(err);
      showToast("error", `导出 MP4 失败：${msg}`);
    } finally {
      setJob(null);
      setBusy(null);
    }
  };

  const handleExportJianying = async () => {
    try {
      setBusy("正在生成剪映草稿...");
      const res = await exportJianyingDialog(project);
      if (res) {
        showToast(
          "success",
          `剪映草稿已生成（${res.video_segments} 镜头 / ${res.subtitle_segments} 字幕）→ ${res.draft_dir}`,
        );
      }
    } catch (err: unknown) {
      const msg =
        typeof err === "object" && err && "message" in err
          ? (err as { message: string }).message
          : errorMessage(err);
      showToast("error", `导出剪映草稿失败：${msg}`);
    } finally {
      setBusy(null);
    }
  };

  const handleExportFcpxml = async () => {
    try {
      setBusy("正在生成 FCPXML...");
      const res = await exportFcpxmlDialog(project);
      if (res) {
        showToast("success", `FCPXML 已导出（${res.clip_count} 镜头）`);
      }
    } catch (err: unknown) {
      const msg =
        typeof err === "object" && err && "message" in err
          ? (err as { message: string }).message
          : errorMessage(err);
      showToast("error", `导出 FCPXML 失败：${msg}`);
    } finally {
      setBusy(null);
    }
  };

  const check = (kind: DeliveryFormat) => {
    const state = finishDocumentInput();
    if (!state || review) return;
    state.setIsPlaying(false);
    setReview(kind);
  };
  const closeReview = () => setReview(null);
  const proceed: Deliver = (output, range, subtitle, encoding) => {
    if (!review) return;
    closeReview();
    const render: Record<DeliveryFormat, Deliver> = {
      mp4: handleExportMp4,
      webm: web.render,
      jianying: handleExportJianying,
      fcpxml: handleExportFcpxml,
    };
    render[review](output, range, subtitle, encoding);
  };

  const importScript = () => {
    closeHome();
    useWorkbenchStore.getState().setIsPlaying(false);
    onOpenImportModal();
  };
  useWorkbenchCommands({
    "project-menu": showMenu,
    "project-new": () => void replace(),
    "project-example": () => void openExample("last-train"),
    "project-tide": () => void openExample("late-tide"),
    "project-open": handleOpen,
    "project-save": () => void handleSave(),
    "project-save-as": () => void handleSave(true),
    "export-video": () => check(isTauriEnv() ? "mp4" : "webm"),
    "export-jianying": () => check("jianying"),
    "export-fcpxml": () => check("fcpxml"),
    "export-srt": () => deliver("srt"),
    "export-csv": () => deliver("csv"),
    "export-board": () => {
      const state = finishDocumentInput();
      if (!state || review || sheet) return;
      state.setIsPlaying(false);
      setSheet({ project: state.project, documentSerial: state.documentSerial });
    },
    "import-script": importScript,
    "import-board": () => showPanel("board"),
    "manage-media": () => showPanel("media"),
    "import-folders": () => {
      if (isTauriEnv()) showPanel("folders");
    },
    "archive-project": () => {
      if (isTauriEnv()) showPanel("archive");
    },
    "qc-panel": () => {
      const state = finishDocumentInput();
      if (!state) return;
      state.setIsPlaying(false);
      setQcOpen(true);
    },
    "episode-template": () => {
      const state = finishDocumentInput();
      if (!state) return;
      state.setIsPlaying(false);
      setTemplateOpen(true);
    },
    "rename-shots": () => {
      const state = finishDocumentInput();
      if (!state) return;
      state.setIsPlaying(false);
      setRenameOpen(true);
    },
    "media-sources": () => {
      const state = finishDocumentInput();
      if (!state) return;
      state.setIsPlaying(false);
      setSourcesOpen(true);
    },
  });
  return (
    <header className="doc-toolbar" aria-label="工程工具栏">
      <h1 className="sr-only">{project.name.trim() || "未命名工程"} · Vedia</h1>
      <PicturePaste />
      {job && <RenderProgress job={job} />}
      {web.progress !== null && (
        <RenderProgress percent={web.progress} format={web.format} cancel={web.cancel} />
      )}
      {menu && (
        <DeferredDialog
          load={loadHome}
          close={closeHome}
          props={{
            ...recovery,
            initialPanel: typeof menu === "string" ? menu : undefined,
            deliver,
            path: projectPath,
            close: closeHome,
            create: () => void replace(),
            openDocument: () => {
              // A picker needs a live parent through its async change event.
              flushSync(closeHome);
              void handleOpen();
            },
            openExample,
            importScript,
            saveAs: () => {
              closeHome();
              void handleSave(true);
            },
            restore: (d) => void replace(d),
          }}
        />
      )}
      <DocumentBar
        layout={layout}
        dirty={dirty}
        recovery={hasRecovery || recovery.failed}
        projectMenu={showMenu}
        open={() => void handleOpen()}
        save={() => void handleSave()}
        importScript={importScript}
        check={check}
        deliver={deliver}
        inspectQc={() => {
          const state = finishDocumentInput();
          if (!state) return;
          state.setIsPlaying(false);
          setQcOpen(true);
        }}
      />
      {sheet && (
        <DeferredDialog load={loadSheet} close={closeSheet} props={{ ...sheet, close: closeSheet }} />
      )}
      {review && (
        <DeferredDialog
          load={loadReview}
          close={closeReview}
          props={{ format: review, inspect, cancel: closeReview, proceed }}
        />
      )}
      {qcOpen && <DeferredDialog load={loadQc} close={() => setQcOpen(false)} props={{ close: () => setQcOpen(false) }} />}
      {templateOpen && (
        <DeferredDialog
          load={loadTemplate}
          close={() => setTemplateOpen(false)}
          props={{ close: () => setTemplateOpen(false) }}
        />
      )}
      {renameOpen && (
        <DeferredDialog
          load={loadRename}
          close={() => setRenameOpen(false)}
          props={{ close: () => setRenameOpen(false) }}
        />
      )}
      {sourcesOpen && (
        <DeferredDialog
          load={loadSources}
          close={() => setSourcesOpen(false)}
          props={{ close: () => setSourcesOpen(false) }}
        />
      )}
    </header>
  );
}
