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
  exportFcpxmlDialog,
  exportJianyingDialog,
  exportMp4Dialog,
  openProjectDialog,
  saveProjectDialog,
} from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

interface TopBarProps {
  onOpenImportModal: () => void;
}

export function TopBar({ onOpenImportModal }: TopBarProps) {
  const project = useWorkbenchStore((s) => s.project);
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

  const handleOpen = async () => {
    try {
      const res = await openProjectDialog();
      if (res) {
        loadProject(res.project, res.path);
        showToast("success", `已打开工程：${res.project.name}`);
      }
    } catch (err) {
      showToast("error", `打开失败：${String(err)}`);
    }
  };

  const handleSave = async () => {
    try {
      const res = await saveProjectDialog(project, projectPath);
      if (res) {
        setProjectPath(res.path);
        showToast("success", `已保存到 ${res.path}`);
      }
    } catch (err) {
      showToast("error", `保存失败：${String(err)}`);
    }
  };

  const handleExportMp4 = async () => {
    try {
      setBusy("正在硬件加速导出 H.264 MP4...");
      const res = await exportMp4Dialog(project);
      if (res) {
        showToast(
          "success",
          `MP4 导出成功（${res.encoder_used}）→ ${res.output_path}${res.srt_path ? "（已附带 .srt）" : ""}`
        );
      }
    } catch (err: unknown) {
      const msg = typeof err === "object" && err && "message" in err ? (err as { message: string }).message : String(err);
      showToast("error", `导出 MP4 失败：${msg}`);
    } finally {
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
          `剪映草稿已生成（${res.video_segments} 镜头 / ${res.subtitle_segments} 字幕）→ ${res.draft_dir}`
        );
      }
    } catch (err: unknown) {
      const msg = typeof err === "object" && err && "message" in err ? (err as { message: string }).message : String(err);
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
        showToast("success", `FCPXML 已导出（${res.clip_count} 镜头），可直接导入达芬奇 / Final Cut Pro`);
      }
    } catch (err: unknown) {
      const msg = typeof err === "object" && err && "message" in err ? (err as { message: string }).message : String(err);
      showToast("error", `导出 FCPXML 失败：${msg}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <header className="h-12 bg-surface-900 border-b border-surface-700/80 px-3 flex items-center justify-between gap-3 select-none shrink-0">
      {/* Brand + Project Meta */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center gap-2 pr-2 border-r border-surface-700/80">
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-sm shadow-indigo-500/30">
            <Clapperboard className="w-4 h-4 text-white" />
          </div>
          <div className="leading-tight">
            <div className="text-xs font-semibold tracking-wide text-white">VEDIA</div>
            <div className="text-[10px] text-slate-400">AI 短剧导演台</div>
          </div>
        </div>

        <input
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
          onClick={onOpenImportModal}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-surface-800 hover:bg-surface-700 text-slate-200 border border-surface-700 transition"
        >
          <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-400" />
          批量导分镜
        </button>

        <button
          onClick={handleOpen}
          className="flex items-center gap-1 px-2 py-1.5 rounded text-xs text-slate-300 hover:bg-surface-800 transition"
          title="打开工程"
        >
          <FolderOpen className="w-3.5 h-3.5" />
          打开
        </button>
        <button
          onClick={handleSave}
          className="flex items-center gap-1 px-2 py-1.5 rounded text-xs text-slate-300 hover:bg-surface-800 transition"
          title="保存工程 (Cmd+S)"
        >
          <Save className="w-3.5 h-3.5" />
          保存
        </button>
      </div>

      {/* Right dual-exit export area */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={handleExportJianying}
          disabled={Boolean(busyLabel)}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 disabled:opacity-40 transition"
          title="一键导出剪映草稿文件夹（保留所有轨道、字幕、音量与原片链接）"
        >
          <Scissors className="w-3.5 h-3.5" />
          导出剪映草稿
        </button>

        <button
          onClick={handleExportFcpxml}
          disabled={Boolean(busyLabel)}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium bg-sky-600/20 hover:bg-sky-600/30 text-sky-300 border border-sky-500/30 disabled:opacity-40 transition"
          title="导出标准 FCPXML（达芬奇 / Final Cut Pro / Premiere）"
        >
          <Film className="w-3.5 h-3.5" />
          FCPXML
        </button>

        <button
          onClick={handleExportMp4}
          disabled={Boolean(busyLabel)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm shadow-indigo-500/25 disabled:opacity-40 transition"
          title="直接硬件加速导出 H.264 MP4 + SRT 字幕"
        >
          <Download className="w-3.5 h-3.5" />
          导出 MP4
        </button>
      </div>
    </header>
  );
}
