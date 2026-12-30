import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowLeft,
  Check,
  FileArchive,
  Folder,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  X,
} from "lucide-react";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { errorMessage, isTauriEnv } from "../lib/api";
import {
  archiveJob,
  isArchiveCancel,
  type ArchiveKind,
  type ArchiveOutput,
  type ArchivePlan,
  type ArchiveProgress,
} from "../lib/nativeArchive";
import { useMediaTask, type MediaPanelProps } from "./MediaPanel";
import { ArchivePlanView, ArchiveResult, ArchiveWriting } from "./ArchivePlanView";
import { Modal } from "./Modal";
import type { Project } from "../types/vedia";
import "../styles/archive.css";

const start = { bytes: 0, completed: 0, name: "准备复制…" };
const kinds = [
  { id: "folder", icon: Folder, title: "便携文件夹", description: "桌面版 · 保留原件，可离线重连" },
  { id: "zip", icon: FileArchive, title: "工程包 ZIP", description: "浏览器与桌面版 · 需完整原件" },
] as const;

export function ArchiveDialog(props: MediaPanelProps) {
  const project = store((s) => s.project);
  const [kind, format] = useState<ArchiveKind>("folder");
  const zip = kind === "zip";
  const [folders, setFolders] = useState<string[]>([]);
  const [parent, setParent] = useState("");
  const [checked, review] = useState<{ project: Project; plan: ArchivePlan }>();
  const plan = checked?.plan;
  const [allowOffline, allow] = useState(false);
  const [output, setOutput] = useState<ArchiveOutput>();
  const [note, inform] = useState("");
  const [writing, write] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [event, report] = useState<ArchiveProgress>(start);
  const job = useRef<ReturnType<typeof archiveJob>>();
  const body = useRef<HTMLDivElement>(null);
  const { busy, run, cancel, error, setError } = useMediaTask();
  const missing = plan?.entries.filter((e) => e.reason).length ?? 0;
  const count = (plan?.entries.length ?? 0) - missing;
  const low = !!plan && plan.available != null && plan.available < plan.bytes;
  const blocked = low || (!!missing && (zip || !allowOffline));
  const stale = !!checked && project !== checked.project;
  const desktop = isTauriEnv();
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [plan, output, writing]);
  useEffect(
    () => () => {
      void job.current?.cancel().catch(() => {});
    },
    [],
  );

  const pick = (source: boolean) =>
    run("选择目录…", async (active) => {
      inform("");
      const chosen = await open({
        title: source ? "选择允许收集的素材来源目录" : "选择便携工程的目标目录",
        directory: true,
        multiple: source,
        canCreateDirectories: !source,
      });
      if (!chosen || !active()) return;
      const selected = typeof chosen === "string" ? [chosen] : chosen;
      if (source) setFolders((old) => [...new Set([...old, ...selected])]);
      else if (selected.length) setParent(selected[0]);
    });
  const inspect = () =>
    run("正在核对原件和可用空间…", async (active) => {
      inform("");
      const plan = await invoke<ArchivePlan>(zip ? "plan_browser_archive" : "plan_archive", {
        project,
        folders,
        parent,
      });
      if (!active()) return;
      allow(false);
      review({ project, plan });
    });
  function adjust() {
    review(undefined);
    allow(false);
    setError("");
    inform("");
  }
  async function save() {
    const state = store.getState();
    if (
      !plan ||
      !checked ||
      job.current ||
      busy ||
      state.busyLabel ||
      blocked ||
      checked.project !== state.project
    )
      return;
    const current = archiveJob(report);
    job.current = current;
    state.setBusy("正在整理便携工程…");
    write(true);
    setStopping(false);
    report(start);
    setError("");
    const options = { project, folders, parent, reviewed: plan };
    try {
      const result = zip
        ? await current.run<ArchiveOutput>("write_browser_archive", options)
        : { path: await current.run<string>("write_archive", { ...options, allowOffline }) };
      setOutput(result);
    } catch (error) {
      adjust();
      if (isArchiveCancel(error)) inform("已取消整理，原工程保持不变。");
      else setError(errorMessage(error));
    } finally {
      state.setBusy(null);
      job.current = undefined;
      write(false);
      setStopping(false);
    }
  }
  async function stop() {
    const current = job.current;
    if (!current?.active || stopping) return;
    setStopping(true);
    try {
      await current.cancel();
    } catch (error) {
      if (job.current !== current) return;
      setError(errorMessage(error));
      setStopping(false);
    }
  }
  const close = () => {
    if (writing) void stop();
    else if (busy) cancel();
    else props.close();
  };
  const back = plan ? adjust : props.back;
  const locked = writing || !!busy;
  return (
    <Modal label="整理便携工程" className="archive" close={close}>
      <header>
        {!output && (
          <button
            className="vd-icon"
            disabled={locked}
            aria-label={plan ? "返回目录设置" : "返回工程管理"}
            onClick={back}
          >
            <ArrowLeft size={17} />
          </button>
        )}
        <div>
          <h2>{plan && !writing && !output ? "核对便携工程" : "整理便携工程"}</h2>
          <p title={project.name}>
            {project.name || "未命名工程"} · {project.episodes.length} 集
          </p>
        </div>
        <button
          className="vd-icon"
          aria-label="关闭整理便携工程"
          disabled={locked}
          onClick={props.close}
        >
          <X size={17} />
        </button>
      </header>
      <div className="archive-body" ref={body}>
        {output ? (
          <ArchiveResult output={output} zip={zip} count={count} missing={missing} />
        ) : writing && plan ? (
          <ArchiveWriting event={event} plan={plan} count={count} stopping={stopping} />
        ) : plan ? (
          <ArchivePlanView
            plan={plan}
            missing={missing}
            zip={zip}
            low={low}
            allow={allowOffline}
            change={allow}
          />
        ) : (
          <>
            <fieldset className="archive-modes" disabled={!!busy} aria-label="副本格式">
              {kinds.map(({ id, title, icon: Icon, description }) => (
                <label key={id} data-active={kind === id}>
                  <input
                    className="sr-only"
                    name="format"
                    type="radio"
                    checked={kind === id}
                    onChange={() => {
                      format(id);
                      setError("");
                      inform("");
                    }}
                    aria-label={title}
                  />
                  <Icon size={21} aria-hidden />
                  <div>
                    <strong>{title}</strong>
                    <span>{description}</span>
                  </div>
                  {kind === id && <Check size={15} aria-hidden />}
                </label>
              ))}
            </fieldset>
            <p>副本包含当前修改和所有分集、剪辑方案引用的素材，包括未选用的候选版本与静音配乐。</p>
            <section className="archive-step">
              <div className="archive-row">
                <h3>素材来源</h3>
                <button className="vd-button" disabled={!desktop || !!busy} onClick={() => pick(true)}>
                  <FolderPlus size={15} />
                  添加来源目录
                </button>
              </div>
              <p>只收集所选目录及其子目录中的原件。请避免选择整个主目录或磁盘。</p>
              {folders.length > 0 && (
                <ul>
                  {folders.map((f) => (
                    <li key={f}>
                      <Folder size={15} aria-hidden />
                      <span>{f}</span>
                      <button
                        className="vd-icon"
                        disabled={!!busy}
                        aria-label={"移除 " + f}
                        onClick={() => setFolders((all) => all.filter((v) => v !== f))}
                      >
                        <X size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="archive-step">
              <div className="archive-row">
                <h3>存放位置</h3>
                <button className="vd-button" disabled={!desktop || !!busy} onClick={() => pick(false)}>
                  <FolderOpen size={15} />
                  选择目标目录
                </button>
              </div>
              <p>在所选位置新建{zip ? " .vedia.zip 工程包" : "独立文件夹"}，重名时自动追加编号。</p>
              {parent && <p className="archive-path">{parent}</p>}
            </section>
            <p>
              {!desktop
                ? "整理本地文件需要桌面版。"
                : zip
                  ? "预检会核对路径、空间，并读取每份获准原件的前 16 字节检查文件格式。"
                  : "预检只读取路径、文件状态与可用空间。"}
            </p>
          </>
        )}
      </div>
      {error && (
        <div className="archive-message" role="alert">
          {error}
        </div>
      )}
      {stale && !writing && !output && (
        <div className="archive-message" role="alert">
          工程已变化，请返回重新预检。
        </div>
      )}
      {note && (
        <div className="archive-message" role="status">
          {note}
        </div>
      )}
      <footer>
        {output ? (
          <button className="vd-button is-primary" onClick={props.close}>
            完成
          </button>
        ) : writing ? (
          <button className="vd-button" onClick={stop} disabled={stopping}>
            取消整理
          </button>
        ) : busy ? (
          <>
            <span role="status">
              <LoaderCircle size={14} className="animate-spin" />
              {busy}
            </span>
            <button className="vd-button" onClick={cancel}>
              取消操作
            </button>
          </>
        ) : plan ? (
          <>
            <button className="vd-button" onClick={adjust}>
              调整目录
            </button>
            <button className="vd-button is-primary" onClick={save} disabled={blocked || stale}>
              {zip ? "生成工程包" : "确认整理"}
            </button>
          </>
        ) : (
          <>
            <button className="vd-button" onClick={props.close}>
              取消
            </button>
            <button className="vd-button is-primary" disabled={!desktop || !parent} onClick={inspect}>
              预检便携工程
            </button>
          </>
        )}
      </footer>
    </Modal>
  );
}
