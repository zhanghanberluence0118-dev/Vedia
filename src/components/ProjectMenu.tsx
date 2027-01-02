import { useState } from "react";
import {
  Archive,
  Download,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  FolderTree,
  History,
  Grid2X2,
  Library,
  Save,
  Subtitles,
  Trash2,
  X,
} from "lucide-react";
import mark from "../assets/mark.svg?inline";
import wordmark from "../assets/wordmark.svg?inline";
import { isTauriEnv } from "../lib/api";
import type { ExampleId } from "../lib/example";
import { shortcutText } from "../lib/keys";
import { runWorkbenchCommand } from "../lib/commands";
import type { Draft } from "../lib/recovery";
import { frameUs } from "../lib/time";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import { Modal } from "./Modal";
import { ExampleCovers } from "./ExampleCovers";
import { DeferredDialog } from "./DeferredDialog";
import "../styles/project.css";

interface Props {
  initialPanel?: Panel;
  drafts: Draft[];
  last: number;
  failed: boolean;
  path: string | null;
  close: () => void;
  deliver: (kind: "srt" | "csv") => void;
  create: () => void;
  openDocument: () => void;
  importScript: () => void;
  openExample: (id: ExampleId) => void;
  saveAs: () => void;
  restore: (draft: Draft) => void;
  remove: (id: string) => void;
}

const panels = {
  board: () => import("./BoardImport"),
  media: async () => ({ default: (await import("./MediaManager")).MediaManager }),
  folders: async () => ({ default: (await import("./FolderImport")).FolderImport }),
  archive: async () => ({ default: (await import("./ArchiveDialog")).ArchiveDialog }),
};
export type Panel = keyof typeof panels;

export default function ProjectMenu(props: Props) {
  const [panel, setPanel] = useState<Panel | null>(props.initialPanel ?? null);
  if (!panel) return <ProjectHome {...props} open={setPanel} />;
  const controls = { close: props.close, back: () => setPanel(null) };
  return <DeferredDialog load={panels[panel]} props={controls} close={controls.back} />;
}

function RecentDrafts({
  drafts,
  restore,
  remove,
  last,
  failed,
  busy,
}: Pick<Props, "drafts" | "restore" | "remove" | "last" | "failed"> & { busy: boolean }) {
  const [deleting, setDeleting] = useState("");
  return (
    <section className="project-recovery">
      <h3>
        <History size={15} aria-hidden />
        本机恢复草稿
      </h3>
      {!!last && !failed && (
        <p role="status">本次编辑最近备份于 {new Date(last).toLocaleTimeString()}</p>
      )}
      {failed ? (
        <p className="project-storage-error">本机恢复存储异常，请手动保存工程。</p>
      ) : (
        <p>
          {isTauriEnv()
            ? "自动保留未保存的编辑和素材路径。恢复后请另行保存。"
            : "草稿和导入的素材保存在当前浏览器中。清除网站数据或退出私密浏览后，草稿会丢失。"}
        </p>
      )}
      {!drafts.length && !failed && <p className="no-drafts">没有其他待恢复的草稿</p>}
      <ul>
        {drafts.map((d) => (
          <li key={d.id}>
            <div>
              <strong title={d.project.name}>{d.project.name || "未命名工程"}</strong>
              <p>
                <time>{new Date(d.timestamp).toLocaleString()}</time> · {d.project.episodes.length} 集
              </p>
            </div>
            {deleting === d.id ? (
              <>
                <button className="vd-button is-quiet" disabled={busy} onClick={() => setDeleting("")}>
                  取消
                </button>
                <button className="vd-button is-danger" disabled={busy} onClick={() => remove(d.id)}>
                  确认删除草稿
                </button>
              </>
            ) : (
              <>
                <button className="vd-button" disabled={busy} onClick={() => restore(d)}>
                  恢复副本
                </button>
                <button
                  className="vd-icon"
                  disabled={busy}
                  aria-label={"删除草稿 " + d.project.name}
                  title="删除草稿"
                  onClick={() => setDeleting(d.id)}
                >
                  <Trash2 size={15} />
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ProjectHome({
  open,
  create,
  openDocument,
  saveAs,
  importScript,
  deliver,
  openExample,
  close,
  path,
  ...drafts
}: Props & { open: (panel: Panel) => void }) {
  const project = useStore((s) => s.project);
  const dirty = useStore((s) => s.project !== s.savedProject);
  const status = useStore((s) => s.busyLabel);
  const error = useStore((s) => (s.toast?.type === "error" ? s.toast.text : null));
  const desktop = isTauriEnv();
  const busy = !!status;
  const fps = Number((1000000 / frameUs(project.settings.fps)).toFixed(3));
  const recent = <RecentDrafts {...drafts} busy={busy} />;
  return (
    <Modal label="工程管理" className="project-home" close={busy ? undefined : close} dismissOutside>
      <div className="project-side">
        <div className="project-brand">
          <img src={mark} alt="" />
          <img src={wordmark} alt="Vedia" />
        </div>
        <nav aria-label="工程操作">
          <div>
            <button onClick={create} disabled={busy}>
              <FilePlus2 />
              新建空白工程
            </button>
            <button onClick={openDocument} disabled={busy}>
              <FolderOpen />
              打开工程<kbd>{shortcutText("⌘O")}</kbd>
            </button>
          </div>
          <div>
            <button onClick={() => open("media")} disabled={busy}>
              <Library />
              素材管理
            </button>
            <button onClick={() => open("board")} disabled={busy}>
              <Grid2X2 />
              拆分分镜图
            </button>
            <button onClick={importScript} disabled={busy}>
              <FileSpreadsheet />
              批量导分镜
            </button>
            {desktop && (
              <button onClick={() => open("folders")} disabled={busy}>
                <FolderTree />
                按镜头目录导入
              </button>
            )}
            {desktop && (
              <button onClick={() => open("archive")} disabled={busy}>
                <Archive />
                整理便携工程
              </button>
            )}
            <button
              onClick={() => {
                close();
                runWorkbenchCommand("episode-template");
              }}
              disabled={busy}
            >
              <FilePlus2 />
              剧集模板
            </button>
            <button
              onClick={() => {
                close();
                runWorkbenchCommand("rename-shots");
              }}
              disabled={busy}
            >
              <FileText />
              批量整理镜号
            </button>
          </div>
          <div>
            <button onClick={() => deliver("srt")} disabled={busy}>
              <Subtitles />
              导出字幕 SRT
            </button>
            <button onClick={() => deliver("csv")} disabled={busy}>
              <FileText />
              导出分镜清单 CSV
            </button>
          </div>
        </nav>
      </div>
      <button
        className="vd-icon project-close"
        title="关闭工程面板"
        aria-label="关闭工程面板"
        disabled={busy}
        onClick={close}
      >
        <X size={16} />
      </button>
      <div className="project-main">
        <header>
          <div>
            <h2 title={project.name}>{project.name.trim() || "未命名工程"}</h2>
            <p>
              {project.episodes.length} 集 <span>·</span> {project.assets.length} 项素材 <span>·</span>{" "}
              {project.settings.aspect} <span>·</span> {fps} fps
            </p>
          </div>
          <button className="vd-button is-primary" disabled={busy} onClick={saveAs}>
            {desktop ? (
              <>
                <Save size={15} />
                另存为…
              </>
            ) : (
              <>
                <Download size={15} />
                下载工程包
              </>
            )}
          </button>
        </header>
        <p className="project-location" title={path ?? undefined}>
          {desktop
            ? (path ?? "当前工程尚未保存到文件")
            : dirty
              ? "有未保存的修改。下载工程包可保留全部版本和素材。"
              : "工程包包含全部分集、剪辑方案和原始素材。"}
        </p>
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
        {!!drafts.drafts.length && recent}
        <section className="project-examples">
          <h3>试剪样片</h3>
          <ExampleCovers open={openExample} disabled={busy} />
        </section>
        {!drafts.drafts.length && recent}
      </div>
    </Modal>
  );
}
