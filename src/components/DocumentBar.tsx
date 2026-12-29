import { useRef, useState } from "react";
import {
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Film,
  FolderOpen,
  MoreHorizontal,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Redo2,
  RotateCcw,
  Save,
  Scissors,
  Share,
  Subtitles,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import icon from "../assets/vedia.svg?inline";
import { panelNames, type Panel } from "../lib/layout";
import { projectRate } from "../lib/time";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import { LibraryMenu, menuBelow, type MenuAction, type MenuPosition } from "./LibraryControls";
import type { WorkspaceLayout } from "./useWorkspaceLayout";
import "../styles/toolbar.css";

const rates = [
  ["24000/1001", "23.976"],
  ["24/1", "24"],
  ["25/1", "25"],
  ["30000/1001", "29.97"],
  ["30/1", "30"],
  ["50/1", "50"],
  ["60000/1001", "59.94"],
  ["60/1", "60"],
];
const aspects = [
  ["9:16", "竖屏"],
  ["16:9", "横屏"],
  ["1:1", "方形"],
];
const panelIcons: Record<Panel, LucideIcon> = {
  sidebar: PanelLeft,
  inspector: PanelRight,
  timeline: PanelBottom,
};

type Props = {
  layout: WorkspaceLayout;
  dirty: boolean;
  recovery: boolean;
  projectMenu: () => void;
  open: () => void;
  save: () => void;
  importScript: () => void;
  check: (kind: "mp4" | "jianying" | "fcpxml") => void;
  deliver: (kind: "csv" | "srt") => void;
};

function FormatSelect({
  value,
  label,
  choices,
  change,
  unit = "",
}: {
  value: string;
  label: string;
  choices: string[][];
  change: (value: string) => void;
  unit?: string;
}) {
  const current = choices.find((pair) => pair[0] === value);
  return (
    <label className="doc-format">
      <span aria-hidden="true">{unit ? (current?.[1] ?? value) + unit : value}</span>
      <ChevronDown size={10} aria-hidden="true" />
      <select value={value} onChange={(e) => change(e.target.value)} title={label} aria-label={label}>
        {!current && <option value={value}>{value}</option>}
        {choices.map(([id, display]) => (
          <option key={id} value={id}>
            {unit ? display + unit : id + " " + display}
          </option>
        ))}
      </select>
    </label>
  );
}

function DocumentTitle({ dirty }: { dirty: boolean }) {
  const project = useStore((s) => s.project);
  const path = useStore((s) => s.projectPath);
  const update = useStore((s) => s.updateProjectMeta);
  const initial = useRef(project.name);
  return (
    <div className="doc-title">
      <div className="doc-name" data-name={project.name || "工程名称"}>
        <input
          aria-label="工程名称"
          autoComplete="off"
          value={project.name}
          onFocus={(e) => {
            initial.current = project.name;
            e.target.select();
          }}
          onChange={(e) => update({ name: e.target.value })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") {
              update({ name: initial.current });
              e.currentTarget.blur();
            }
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
          onBlur={(e) => {
            if (!e.target.value.trim()) update({ name: initial.current.trim() || "未命名工程" });
          }}
          title={path || project.name}
          placeholder="工程名称"
          spellCheck={false}
        />
        {dirty && <span title="尚未保存" className="doc-unsaved" aria-label="尚未保存" role="img" />}
      </div>
      <div className="doc-format-row">
        <FormatSelect
          value={project.settings.aspect}
          choices={aspects}
          label="画幅比例"
          change={(aspect) => update({ aspect })}
        />
        <span aria-hidden="true">·</span>
        <FormatSelect
          value={projectRate(project.settings.fps)}
          choices={rates}
          label="帧率"
          unit=" fps"
          change={(fps) => update({ fps })}
        />
      </div>
    </div>
  );
}

function PanelToggle({
  layout,
  panel,
  number,
}: {
  layout: WorkspaceLayout;
  panel: Panel;
  number: number;
}) {
  const selected = layout.geometry[panel].visible;
  const label = panelNames[panel];
  const Icon = panelIcons[panel];
  return (
    <button
      aria-label={label}
      aria-pressed={selected}
      aria-controls={"workspace-" + panel}
      className={"vd-icon doc-toggle is-" + panel}
      title={(selected ? "隐藏" : "显示") + label + "  ⌥⌘" + number}
      onClick={() => layout.toggle(panel)}
    >
      <Icon size={17} />
    </button>
  );
}

export function DocumentBar({
  layout,
  dirty,
  recovery,
  projectMenu,
  open,
  save,
  importScript,
  check,
  deliver,
}: Props) {
  const [menu, setMenu] = useState<{ at: MenuPosition; kind: "export" | "tools" } | null>(null);
  const undoLabel = useStore((s) => s.undoStack[s.undoStack.length - 1]?.label);
  const redoLabel = useStore((s) => s.redoStack[s.redoStack.length - 1]?.label);
  const busy = useStore((s) => !!s.busyLabel);
  const { undo, redo } = useStore.getState();
  const undoName = "撤销" + (undoLabel ?? "");
  const redoName = "重做" + (redoLabel ?? "");
  const exportItems: MenuAction[] = [
    { label: "导出 MP4", icon: Share, run: () => check("mp4"), hint: "⌘E" },
    { label: "导出剪映草稿", icon: Scissors, run: () => check("jianying") },
    { label: "导出 FCPXML", icon: Film, run: () => check("fcpxml") },
    { label: "字幕 SRT", icon: Subtitles, run: () => deliver("srt"), separator: true },
    { label: "分镜表 CSV", icon: FileText, run: () => deliver("csv") },
  ];
  const tools: MenuAction[] = [
    { label: "打开工程", icon: FolderOpen, hint: "⌘O", run: open },
    { label: "保存工程", icon: Save, hint: "⌘S", run: save },
    { label: "批量导分镜", icon: FileSpreadsheet, run: importScript },
    { label: undoName, icon: Undo2, hint: "⌘Z", run: undo, disabled: !undoLabel, separator: true },
    { label: redoName, icon: Redo2, hint: "⇧⌘Z", run: redo, disabled: !redoLabel },
    {
      label: layout.geometry.timeline.visible ? "隐藏时间线" : "显示时间线",
      icon: PanelBottom,
      run: () => layout.toggle("timeline"),
      separator: true,
    },
    { label: "还原工作区", icon: RotateCcw, run: layout.reset },
  ];
  const isExport = menu?.kind === "export";
  return (
    <>
      <div className="doc-left">
        <button
          aria-label="工程管理"
          disabled={busy}
          onClick={projectMenu}
          aria-haspopup="dialog"
          title="工程管理 · 新建、另存为与恢复草稿"
          className="doc-project"
        >
          <img src={icon} width="32" height="32" alt="Vedia" />
          <ChevronDown size={12} />
          {recovery && <i />}
        </button>
        <PanelToggle layout={layout} panel="sidebar" number={1} />
        <span className="doc-divider doc-wide" />
        <div className="doc-group doc-wide">
          <button
            disabled={busy}
            onClick={open}
            className="vd-icon"
            aria-label="打开工程"
            title="打开工程"
          >
            <FolderOpen size={17} />
          </button>
          <button
            disabled={busy}
            onClick={save}
            className="vd-icon"
            aria-label="保存工程"
            title="保存工程 (Cmd+S)"
          >
            <Save size={16} />
          </button>
        </div>
        <div className="doc-group doc-history">
          <button
            onClick={undo}
            disabled={busy || !undoLabel}
            className="vd-icon"
            aria-label={undoName}
            title="撤销 (Cmd+Z)"
            data-label={undoName}
          >
            <Undo2 size={17} />
          </button>
          <button
            onClick={redo}
            disabled={busy || !redoLabel}
            className="vd-icon"
            aria-label={redoName}
            title="重做 (Cmd+Shift+Z)"
            data-label={redoName}
          >
            <Redo2 size={17} />
          </button>
        </div>
        <button
          onClick={importScript}
          disabled={busy}
          title="批量导分镜"
          aria-label="批量导分镜"
          className="vd-button is-quiet doc-import"
        >
          <FileSpreadsheet size={16} />
          <span>批量导分镜</span>
        </button>
      </div>
      <DocumentTitle dirty={dirty} />
      <div className="doc-right">
        <button
          className="vd-icon doc-more"
          disabled={busy}
          aria-haspopup="menu"
          aria-label="更多操作"
          title="更多操作"
          aria-expanded={menu?.kind === "tools"}
          onClick={(e) => setMenu({ at: menuBelow(e.currentTarget), kind: "tools" })}
        >
          <MoreHorizontal size={18} />
        </button>
        <PanelToggle layout={layout} panel="timeline" number={3} />
        <PanelToggle layout={layout} panel="inspector" number={2} />
        <span className="doc-divider" />
        <div className="doc-export">
          <button
            aria-label="导出 MP4"
            title="导出 H.264 MP4 + SRT 字幕"
            disabled={busy}
            onClick={() => check("mp4")}
          >
            <Share size={16} />
            <span>导出 MP4</span>
          </button>
          <button
            disabled={busy}
            aria-label="其他导出格式"
            title="其他导出格式"
            aria-haspopup="menu"
            aria-expanded={isExport}
            onClick={(e) => setMenu({ at: menuBelow(e.currentTarget), kind: "export" })}
          >
            <ChevronDown size={13} />
          </button>
        </div>
      </div>
      {menu && (
        <LibraryMenu
          label={isExport ? "导出格式" : "更多操作"}
          at={menu.at}
          actions={isExport ? exportItems : tools}
          close={() => setMenu(null)}
        />
      )}
    </>
  );
}
