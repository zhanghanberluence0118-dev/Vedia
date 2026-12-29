import { ChevronRight, FileSpreadsheet, FolderOpen, Grid2X2, History, Plus } from "lucide-react";
import { runWorkbenchCommand } from "../lib/commands";
import { importShotMedia } from "../lib/drop";
import { shortcutText } from "../lib/keys";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot as Shot } from "../types/vedia";
import { ExampleCovers } from "./ExampleCovers";
import { useProjectSession } from "./ProjectSession";

const recentTime: Intl.DateTimeFormatOptions = {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
};

export function StartFrame({ shot }: { shot: Shot }) {
  const busy = useStore((s) => !!s.busyLabel);
  const { recovery, replace } = useProjectSession();
  const draft = recovery.drafts[0];
  const name = draft?.project.name?.trim() || "未命名工程";
  return (
    <div className="viewer-starter">
      <div>
        <div className="starter-launch">
          <button
            className="vd-button is-primary"
            disabled={busy}
            onClick={() => void importShotMedia(shot.shot_id, "picture", true)}
          >
            <Plus size={17} />
            导入画面
          </button>
          <button
            className="vd-button"
            title={"打开工程 (" + shortcutText("⌘O") + ")"}
            disabled={busy}
            onClick={() => runWorkbenchCommand("project-open")}
          >
            <FolderOpen size={16} aria-hidden />
            打开工程
          </button>
        </div>
        <p>可拖入素材或工程包，也可按 {shortcutText("⌘V")} 粘贴图片</p>
        <div className="starter-methods">
          <button disabled={busy} onClick={() => runWorkbenchCommand("import-script")}>
            <FileSpreadsheet size={15} />
            批量导分镜
          </button>
          <button disabled={busy} onClick={() => runWorkbenchCommand("import-board")}>
            <Grid2X2 size={15} />
            拆分分镜图
          </button>
        </div>
        {draft && (
          <div className="starter-resume">
            <button
              onClick={() => void replace(draft)}
              disabled={busy}
              title={"恢复本机草稿《" + name + "》"}
            >
              <History size={15} aria-hidden />
              恢复草稿
              <bdi>{name}</bdi>
              <time>{new Date(draft.timestamp).toLocaleString("zh-CN", recentTime)}</time>
            </button>
            {recovery.drafts.length > 1 && (
              <button
                onClick={() => runWorkbenchCommand("project-menu")}
                disabled={busy}
                aria-label={"查看全部 " + recovery.drafts.length + " 份草稿"}
              >
                全部 {recovery.drafts.length}
                <ChevronRight size={13} aria-hidden />
              </button>
            )}
          </div>
        )}
        <div className="starter-films">
          <h3>试剪样片</h3>
          <ExampleCovers
            welcome
            open={(id) => runWorkbenchCommand(id === "late-tide" ? "project-tide" : "project-example")}
            disabled={busy}
          />
        </div>
      </div>
    </div>
  );
}
