import type { ReviewItem } from "../lib/director";
import { RenderProgress } from "./RenderProgress";
import { useState, useEffect } from "react";
import { ExportReview } from "./ExportReview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm } from "@tauri-apps/plugin-dialog";
import {
  Clapperboard,
  Download,
  FileSpreadsheet,
  Film,
  FolderOpen,
  Redo2,
  Save,
  Scissors,
  Undo2,
} from "lucide-react";
import {
  errorMessage,
  isTauriEnv,
  exportDocumentDialog,
  exportFcpxmlDialog,
  exportJianyingDialog,
  exportMp4Dialog,
  openProjectDialog,
  openProjectPath,
  saveProjectDialog,
  previewCacheStatus,
  clearPreviewCache,
  clearMediaCache,
} from "../lib/api";
import { ProjectMenu } from "./ProjectMenu";
import { useRecovery, type Draft } from "../lib/recovery";
import type { Project } from "../types/vedia";
import { blankProject, useWorkbenchStore } from "../store/useWorkbenchStore";
import { forgetProject, readRecentProjects, rememberProject } from "../lib/workspace";

interface TopBarProps {
  inspect: (item: ReviewItem) => void;
  onOpenImportModal: () => void;
  onOpenAlign: () => void;
  onOpenScript: () => void;
  onOpenHelp: () => void;
}

export function TopBar({ onOpenImportModal, inspect, onOpenAlign, onOpenScript, onOpenHelp }: TopBarProps) {
  const [job, setJob] = useState<{ id: string; percent: number } | null>(null);
  const [review, setReview] = useState<"mp4" | "jianying" | "fcpxml" | null>(null);
  const project = useWorkbenchStore((s) => s.project);
  const [saved, setSaved] = useState<Project | null>(project);
  const [menu, setMenu] = useState(false);
  const [cacheLabel, setCacheLabel] = useState("尚未生成预览缓存");
  const [recent, setRecent] = useState(readRecentProjects);
  const dirty = saved !== project;
  const recovery = useRecovery(project, dirty);
  const hasRecovery = recovery.drafts.length > 0;
  const showMenu = () => {
    useWorkbenchStore.getState().setIsPlaying(false);
    setMenu(true);
    void previewCacheStatus().then((status) => {
      if (!status) return;
      const mb = (status.bytes / (1024 * 1024)).toFixed(1);
      const limit = Math.round(status.limit_bytes / (1024 * 1024));
      setCacheLabel(`${status.files} 个文件 · ${mb} MB / ${limit} MB`);
    });
  };
  const projectPath = useWorkbenchStore((s) => s.projectPath);
  const undoStack = useWorkbenchStore((s) => s.undoStack);
  const redoStack = useWorkbenchStore((s) => s.redoStack);
  const toolchain = useWorkbenchStore((s) => s.toolchain);
  const busyLabel = useWorkbenchStore((s) => s.busyLabel);

  const updateProjectMeta = useWorkbenchStore((s) => s.updateProjectMeta);
  const loadProject = useWorkbenchStore((s) => s.loadProject);
  const setProjectPath = useWorkbenchStore((s) => s.setProjectPath);
  const undo = useWorkbenchStore((s) => s.undo);
  const redo = useWorkbenchStore((s) => s.redo);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const setBusy = useWorkbenchStore((s) => s.setBusy);

  useEffect(() => {
    if (hasRecovery) showToast("info", "有未保存的本机草稿，点击左上角 VEDIA 恢复。");
  }, [hasRecovery, showToast]);
  useEffect(() => {
    if (recovery.failed) showToast("error", "本机恢复草稿不可用，请及时手动保存。");
  }, [recovery.failed, showToast]);

  useEffect(() => {
    if (!isTauriEnv()) return;
    let prompting = false;
    const subscription = getCurrentWindow().onCloseRequested(async (event) => {
      const state = useWorkbenchStore.getState();
      if (state.busyLabel || prompting) {
        event.preventDefault();
        return;
      }
      if (state.project === saved) return;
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
        else await recovery.discard();
      } catch {
        event.preventDefault();
      } finally {
        prompting = false;
      }
    });
    return () => {
      void subscription.then((stop) => stop());
    };
  }, [saved, recovery.session]);

  const replace = async (draft?: Draft) => {
    try {
      if (dirty) {
        const message = "当前未保存的修改将被放弃，确认切换工程吗？";
        const ok = isTauriEnv()
          ? await confirm(message, {
              kind: "warning",
              okLabel: "放弃修改",
              cancelLabel: "返回编辑",
            })
          : window.confirm(message);
        if (!ok) return;
      }
      const next = draft?.project ?? blankProject();
      recovery.switchDocument(draft);
      loadProject(next, null);
      setSaved(draft ? null : next);
      setMenu(false);
      showToast("success", draft ? "已恢复副本，请保存到文件。" : "已新建空白工程");
    } catch (err) {
      showToast("error", errorMessage(err));
    }
  };

  const handleOpen = async () => {
    try {
      if (
        dirty &&
        !(await confirm("打开其他工程会丢失未保存的修改。", {
          title: "打开工程",
          kind: "warning",
          okLabel: "继续打开",
          cancelLabel: "返回编辑",
        }))
      )
        return;
      setBusy("正在打开工程…");
      const res = await openProjectDialog();
      if (res) {
        recovery.switchDocument();
        loadProject(res.project, res.path);
        setSaved(res.project);
        rememberProject(res.path, res.project.name);
        setRecent(readRecentProjects());
        showToast("success", `已打开工程：${res.project.name}`);
      }
    } catch (err) {
      showToast("error", `打开失败：${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleSave = async (asCopy = false) => {
    try {
      useWorkbenchStore.getState().finishEditing();
      setBusy("正在保存工程…");
      const res = await saveProjectDialog(project, asCopy ? null : projectPath);
      if (res) {
        setProjectPath(res.path);
        setSaved(project);
        rememberProject(res.path, project.name);
        setRecent(readRecentProjects());
        showToast("success", `已保存到 ${res.path}`);
      }
    } catch (err) {
      showToast("error", `保存失败：${errorMessage(err)}`);
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    function save(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.code === "KeyS") {
        e.preventDefault();
        if (!busyLabel && !review && !e.repeat && !document.querySelector("dialog[open]"))
          void handleSave(e.shiftKey);
      }
    }
    window.addEventListener("keydown", save);
    return () => window.removeEventListener("keydown", save);
  });

  const deliver = async (kind: "csv" | "srt") => {
    setMenu(false);
    setBusy("正在导出本集文档…");
    try {
      const path = await exportDocumentDialog(project, kind);
      if (path) showToast("success", "已导出到 " + path);
    } catch (err) {
      showToast("error", "导出失败：" + errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleExportMp4 = async () => {
    try {
      setBusy("正在导出 H.264 MP4...");
      const res = await exportMp4Dialog(project, setJob);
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

  const check = (kind: typeof review) => {
    useWorkbenchStore.getState().setIsPlaying(false);
    setReview(kind);
  };

  return (
    <header className="h-12 bg-surface-900 border-b border-surface-700/80 px-3 flex items-center justify-between gap-3 select-none shrink-0">
      {job && <RenderProgress job={job} />}
      {menu && (
        <ProjectMenu
          deliver={deliver}
          {...recovery}
          path={projectPath}
          close={() => setMenu(false)}
          create={() => void replace()}
          saveAs={() => {
            setMenu(false);
            void handleSave(true);
          }}
          restore={(d) => void replace(d)}
          recent={recent}
          openRecent={(path) => {
            setMenu(false);
            void (async () => {
              try {
                const res = await openProjectPath(path);
                recovery.switchDocument();
                loadProject(res.project, res.path);
                setSaved(res.project);
                rememberProject(res.path, res.project.name);
                setRecent(readRecentProjects());
                showToast("success", `已打开工程：${res.project.name}`);
              } catch (err) {
                forgetProject(path);
                setRecent(readRecentProjects());
                showToast("error", `打开失败：${errorMessage(err)}`);
              }
            })();
          }}
          cacheLabel={cacheLabel}
          clearCache={() => {
            void clearPreviewCache().then((status) => {
              if (!status) return;
              setCacheLabel("预览缓存已清空");
              showToast("success", "已清空轻量预览缓存");
            });
          }}
          clearMedia={() => {
            void clearMediaCache()
              .then((bytes) =>
                showToast(
                  "success",
                  bytes ? `已清理本机缓存 ${Math.max(1, Math.round(bytes / 1024))} KB` : "已清理本机缓存",
                ),
              )
              .catch((err) => showToast("error", errorMessage(err)));
          }}
        />
      )}
      {/* Brand + Project Meta */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          aria-label="工程管理"
          disabled={!!busyLabel}
          onClick={showMenu}
          title="工程管理 · 新建、另存为与恢复草稿"
          className="relative flex items-center gap-2 pr-2 border-r border-surface-700/80 hover:text-indigo-300"
        >
          {(hasRecovery || recovery.failed) && (
            <span className="absolute top-0 left-5 w-2 h-2 rounded-full bg-amber-300" />
          )}
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-sm shadow-indigo-500/30">
            <Clapperboard className="w-4 h-4 text-white" />
          </div>
          <div className="leading-tight">
            <div className="text-xs font-semibold tracking-wide text-white">VEDIA</div>
            <div className="text-[10px] text-slate-400">工程管理 ▾</div>
          </div>
        </button>

        <input
          aria-label="工程名称"
          value={project.name}
          onChange={(e) => updateProjectMeta({ name: e.target.value })}
          className="bg-transparent hover:bg-surface-800 focus:bg-surface-800 text-sm font-medium text-slate-100 px-2 py-1 rounded outline-none w-40 transition"
          placeholder="短剧项目名"
        />

        <select
          value={project.settings.aspect}
          onChange={(e) => updateProjectMeta({ aspect: e.target.value })}
          className="bg-surface-800 text-xs text-slate-200 px-2 py-1 rounded border border-surface-700 outline-none"
          title="画幅比例"
        >
          <option value="9:16">9:16 竖屏短剧</option>
          <option value="16:9">16:9 横屏</option>
          <option value="1:1">1:1 方形</option>
        </select>

        <select
          value={project.settings.fps}
          onChange={(e) => updateProjectMeta({ fps: e.target.value })}
          className="bg-surface-800 text-xs text-slate-200 px-2 py-1 rounded border border-surface-700 outline-none"
          title="帧率"
        >
          <option value="24/1">24 fps</option>
          <option value="25/1">25 fps</option>
          <option value="30/1">30 fps</option>
        </select>

        {toolchain && (
          <span
            className="hidden xl:inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-surface-800 text-slate-400 border border-surface-700"
            title={toolchain.ffmpeg_path ?? "未检测到 FFmpeg"}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                toolchain.ffmpeg_path ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
            {toolchain.hardware_accelerated ? "VideoToolbox 硬件加速" : toolchain.video_encoder}
          </span>
        )}
      </div>

      {/* Center actions */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={undo}
          disabled={undoStack.length === 0}
          className="p-1.5 rounded hover:bg-surface-800 text-slate-300 disabled:opacity-30 transition"
          title="撤销 (Cmd+Z)"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          onClick={redo}
          disabled={redoStack.length === 0}
          className="p-1.5 rounded hover:bg-surface-800 text-slate-300 disabled:opacity-30 transition"
          title="重做 (Cmd+Shift+Z)"
        >
          <Redo2 className="w-4 h-4" />
        </button>

        <div className="w-px h-4 bg-surface-700 mx-1" />

        <button
          onClick={() => {
            useWorkbenchStore.getState().setIsPlaying(false);
            onOpenImportModal();
          }}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-surface-800 hover:bg-surface-700 text-slate-200 border border-surface-700 transition"
        >
          <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-400" />
          批量导分镜
        </button>

        <button
          onClick={() => {
            useWorkbenchStore.getState().setIsPlaying(false);
            onOpenScript();
          }}
          className="px-2.5 py-1.5 rounded text-xs font-medium bg-surface-800 hover:bg-surface-700 text-slate-200 border border-surface-700"
        >
          本集台词
        </button>
        <button
          onClick={() => {
            useWorkbenchStore.getState().setIsPlaying(false);
            onOpenAlign();
          }}
          className="px-2.5 py-1.5 rounded text-xs font-medium bg-surface-800 hover:bg-surface-700 text-slate-200 border border-surface-700"
        >
          对齐时长
        </button>
        <button
          onClick={onOpenHelp}
          className="px-2 py-1.5 rounded text-xs text-slate-300 hover:bg-surface-800"
          title="快捷键一览 (?)"
        >
          ?
        </button>

        <button
          disabled={Boolean(busyLabel)}
          onClick={handleOpen}
          className="flex items-center gap-1 px-2 py-1.5 rounded text-xs text-slate-300 hover:bg-surface-800 transition"
          title="打开工程"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          打开
        </button>
        <button
          disabled={Boolean(busyLabel)}
          onClick={() => void handleSave()}
          className="flex items-center gap-1 px-2 py-1.5 rounded text-xs text-slate-300 hover:bg-surface-800 transition"
          title="保存工程 (Cmd+S)"
        >
          <Save className="w-3.5 h-3.5" />
          保存{dirty && <span title="尚未保存" className="h-1.5 w-1.5 rounded-full bg-amber-300" />}
        </button>
      </div>

      {/* Right dual-exit export area */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={() => check("jianying")}
          disabled={Boolean(busyLabel)}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 disabled:opacity-40 transition"
          title="一键导出剪映草稿文件夹（保留所有轨道、字幕、音量与原片链接）"
        >
          <Scissors className="w-3.5 h-3.5" />
          导出剪映草稿
        </button>

        <button
          onClick={() => check("fcpxml")}
          disabled={Boolean(busyLabel)}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-sky-600/20 hover:bg-sky-600/30 text-sky-300 border border-sky-500/30 disabled:opacity-40 transition"
          title="导出标准 FCPXML（达芬奇 / Final Cut Pro / Premiere）"
        >
          <Film className="w-3.5 h-3.5" />
          FCPXML
        </button>

        <button
          onClick={() => check("mp4")}
          disabled={Boolean(busyLabel)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm shadow-indigo-500/25 disabled:opacity-40 transition"
          title="导出 H.264 MP4 + SRT 字幕"
        >
          <Download className="w-3.5 h-3.5" />
          导出 MP4
        </button>
      </div>
      {review && (
        <ExportReview
          inspect={inspect}
          cancel={() => setReview(null)}
          proceed={() => {
            setReview(null);
            void {
              mp4: handleExportMp4,
              jianying: handleExportJianying,
              fcpxml: handleExportFcpxml,
            }[review]();
          }}
        />
      )}
    </header>
  );
}
