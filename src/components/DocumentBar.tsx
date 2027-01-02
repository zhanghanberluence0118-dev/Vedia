import { useRef, useState } from "react";
import {
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Film,
  FolderOpen,
  GalleryHorizontal,
  Grid2X2,
  MessageSquareText,
  PanelsTopLeft,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Keyboard,
  Scissors,
  Share,
  Subtitles,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { shortcutText } from "../lib/keys";
import { runWorkbenchCommand } from "../lib/commands";
import icon from "../assets/mark.svg?inline";
import { panelNames, studioModes, studioModeNames, type StudioMode, type Panel } from "../lib/layout";
import type { DeliveryFormat } from "../lib/delivery";
import { isTauriEnv } from "../lib/api";
import { QcBadge } from "./QcBadge";
import { projectRate } from "../lib/time";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import { LibraryMenu, menuBelow, type MenuAction, type MenuPosition } from "./LibraryControls";
import type { WorkspaceLayout } from "./useWorkspaceLayout";
import "../styles/toolbar.css";
import "../styles/production.css";

import { rates, aspects } from "../lib/formats";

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
  check: (kind: DeliveryFormat) => void;
  deliver: (kind: "csv" | "srt") => void;
  inspectQc: () => void;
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

function DocumentTitle({
  dirty,
  busy,
  menu,
  more,
}: {
  dirty: boolean;
  busy: boolean;
  menu: boolean;
  more: (button: HTMLButtonElement) => void;
}) {
  const project = useStore((s) => s.project);
  const path = useStore((s) => s.projectPath);
  const update = useStore((s) => s.updateProjectMeta);
  const initial = useRef(project.name);
  return (
    <div className="doc-title">
      <div className="doc-name" data-name={project.name || "工程名称"}>
        <input
          aria-label="工程名称"
          data-document-input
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
      <button
        className="vd-icon doc-more"
        disabled={busy}
        aria-haspopup="menu"
        aria-label="更多操作"
        title="工程操作"
        aria-expanded={menu}
        onClick={(e) => more(e.currentTarget)}
      >
        <ChevronDown size={15} />
      </button>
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
      aria-keyshortcuts={"Control+Alt+" + number + " Meta+Alt+" + number}
      className={"vd-icon doc-toggle is-" + panel}
      title={(selected ? "隐藏" : "显示") + label + "  " + shortcutText("⌥⌘" + number)}
      onClick={() => layout.toggle(panel)}
    >
      <Icon size={17} />
    </button>
  );
}

const modeIcons: Record<StudioMode, LucideIcon> = {
  cut: PanelsTopLeft,
  select: GalleryHorizontal,
  review: MessageSquareText,
};

function WorkspaceModes({ layout, disabled }: { layout: WorkspaceLayout; disabled: boolean }) {
  const group = useRef<HTMLDivElement>(null);
  return (
    <div
      className="doc-modes"
      role="radiogroup"
      aria-label="工作区"
      ref={group}
      onKeyDown={(event) => {
        const delta =
          event.key === "ArrowLeft" || event.key === "ArrowUp"
            ? -1
            : event.key === "ArrowRight" || event.key === "ArrowDown"
              ? 1
              : 0;
        if (!delta && event.key !== "Home" && event.key !== "End" && event.code !== "Space") return;
        event.preventDefault();
        event.stopPropagation();
        if (disabled) return;
        const index =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? studioModes.length - 1
              : (studioModes.indexOf(layout.mode) + studioModes.length + delta) % studioModes.length;
        if (delta || studioModes[index] !== layout.mode) {
          layout.changeMode(studioModes[index]);
          group.current?.querySelectorAll("button")[index]?.focus();
        }
      }}
    >
      {studioModes.map((mode, i) => {
        const Icon = modeIcons[mode];
        const selected = layout.mode === mode;
        const label = studioModeNames[mode];
        return (
          <button
            key={mode}
            role="radio"
            aria-checked={selected}
            aria-label={label}
            title={label + "工作区 (" + shortcutText("⇧" + (i + 1)) + ")"}
            aria-keyshortcuts={"Shift+" + (i + 1)}
            tabIndex={selected ? 0 : -1}
            onClick={(e) => {
              layout.changeMode(mode);
              // Keep roving focus for keyboard users. After a pointer click,
              // space and arrows should act on the media again.
              if (e.detail > 0) e.currentTarget.blur();
            }}
            disabled={disabled}
          >
            <Icon size={16} />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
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
  inspectQc,
}: Props) {
  const [menu, setMenu] = useState<{ at: MenuPosition; kind: "export" | "tools" } | null>(null);
  const undoLabel = useStore((s) => s.undoStack[s.undoStack.length - 1]?.label);
  const redoLabel = useStore((s) => s.redoStack[s.redoStack.length - 1]?.label);
  const busy = useStore((s) => !!s.busyLabel);
  const { undo, redo } = useStore.getState();
  const undoName = "撤销" + (undoLabel ?? "");
  const redoName = "重做" + (redoLabel ?? "");
  const desktop = isTauriEnv();
  const exportItems: MenuAction[] = desktop
    ? [
        { label: "导出 MP4", icon: Share, run: () => check("mp4"), hint: "⌘E" },
        { label: "导出剪映草稿", icon: Scissors, run: () => check("jianying") },
        { label: "导出 FCPXML", icon: Film, run: () => check("fcpxml") },
      ]
    : [{ label: "导出 WebM 或 MP4", icon: Share, run: () => check("webm"), hint: "⌘E" }];
  exportItems.push(
    { label: "字幕 SRT", icon: Subtitles, run: () => deliver("srt"), separator: true },
    { label: "分镜表 CSV", icon: FileText, run: () => deliver("csv") },
    { label: "分镜图 PNG", icon: Grid2X2, run: () => runWorkbenchCommand("export-board") },
  );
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
    {
      label: "命令搜索",
      icon: Search,
      run: () => runWorkbenchCommand("palette"),
      hint: "⌘K",
      separator: true,
    },
    { label: "键盘快捷键", icon: Keyboard, run: () => runWorkbenchCommand("shortcuts"), hint: "?" },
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
          <img src={icon} width="27" height="27" alt="Vedia" />
          {recovery && <i />}
        </button>
        <span className="doc-divider" />
      </div>
      <DocumentTitle
        dirty={dirty}
        busy={busy}
        menu={menu?.kind === "tools"}
        more={(button) => setMenu({ at: menuBelow(button), kind: "tools" })}
      />
      <WorkspaceModes layout={layout} disabled={busy} />
      <div className="doc-right">
        <button
          className="vd-icon doc-find"
          title={"命令搜索 (" + shortcutText("⌘K") + ")"}
          aria-label="命令搜索"
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+K Control+K"
          disabled={busy}
          onClick={() => runWorkbenchCommand("palette")}
        >
          <Search size={17} />
        </button>
        <div className="doc-group doc-history">
          <button
            onClick={undo}
            disabled={busy || !undoLabel}
            className="vd-icon"
            aria-label={undoName}
            title={"撤销 (" + shortcutText("⌘Z") + ")"}
            data-label={undoName}
          >
            <Undo2 size={17} />
          </button>
          <button
            onClick={redo}
            disabled={busy || !redoLabel}
            className="vd-icon"
            aria-label={redoName}
            title={"重做 (" + shortcutText("⇧⌘Z") + ")"}
            data-label={redoName}
          >
            <Redo2 size={17} />
          </button>
        </div>
        <span className="doc-divider" />
        <PanelToggle layout={layout} panel="sidebar" number={1} />
        <PanelToggle layout={layout} panel="timeline" number={3} />
        <PanelToggle layout={layout} panel="inspector" number={2} />
        <QcBadge open={inspectQc} />
        <div className="doc-export">
          <button
            aria-label={desktop ? "导出 MP4" : "导出 WebM 或 MP4"}
            title={desktop ? "导出 H.264 MP4 + SRT 字幕" : "导出审片视频 · WebM 或 MP4"}
            disabled={busy}
            onClick={() => check(desktop ? "mp4" : "webm")}
          >
            <Share size={16} />
            <span>导出</span>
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
