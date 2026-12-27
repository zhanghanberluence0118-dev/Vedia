import { useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Archive, CheckCircle2, FolderOpen, FolderPlus, X } from "lucide-react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { errorMessage, isTauriEnv } from "../lib/api";
import { uid } from "../lib/time";
import { action, MediaPanel, primary, useMediaTask, type MediaPanelProps } from "./MediaPanel";

interface Entry {
  source: string;
  relative: string;
  bytes: number;
  reason: string | null;
  stamp: string;
  references: number;
}
interface ArchivePlan {
  folder: string;
  entries: Entry[];
  bytes: number;
  available: number | null;
  unused: number;
}
interface Progress {
  bytes: number;
  completed: number;
  name: string;
}

function size(bytes: number) {
  const i = Math.max(0, Math.min(4, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024))));
  return (bytes / 1024 ** i).toFixed(i ? 1 : 0) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][i];
}

export function ArchiveDialog(props: MediaPanelProps) {
  const project = useWorkbenchStore((s) => s.project);
  const [folders, setFolders] = useState<string[]>([]);
  const [parent, setParent] = useState("");
  const [plan, setPlan] = useState<ArchivePlan | null>(null);
  const [allowOffline, setAllow] = useState(false);
  const [output, setOutput] = useState("");
  const [job, setJob] = useState("");
  const [stopping, setStopping] = useState(false);
  const [event, setEvent] = useState<Progress>({ bytes: 0, completed: 0, name: "" });
  const { busy, run, status, setError } = useMediaTask();
  const missing = plan?.entries.filter((e) => e.reason).length ?? 0;
  const count = (plan?.entries.length ?? 0) - missing;
  const low = plan?.available != null && plan.available < plan.bytes;
  const desktop = isTauriEnv();
  const pick = (source: boolean) =>
    run("选择目录…", async (active) => {
      const chosen = await open({
        title: source ? "选择允许收集的素材来源目录" : "选择便携工程的目标目录",
        directory: true,
        multiple: source,
      });
      if (!chosen || !active()) return;
      const selected = typeof chosen === "string" ? [chosen] : chosen;
      if (source) setFolders([...new Set([...folders, ...selected])]);
      else if (selected.length) setParent(selected[0]);
    });
  const inspect = () =>
    run("核对媒体引用与可用空间…", async (active) => {
      const review = await invoke<ArchivePlan>("plan_archive", { project, folders, parent });
      if (!active()) return;
      setAllow(false);
      setPlan(review);
    });
  const write = async () => {
    if (!plan || job || busy || low || (missing && !allowOffline)) return;
    if (useWorkbenchStore.getState().project !== project) {
      setError("工程已变化，请重新预检。");
      return;
    }
    const jobId = uid();
    let active = true;
    setJob(jobId);
    setStopping(false);
    setError("");
    setEvent({ bytes: 0, completed: 0, name: "准备复制…" });
    const progress = new Channel<Progress>();
    progress.onmessage = (value) => {
      if (active) setEvent(value);
    };
    try {
      const output = await invoke<string>("write_archive", {
        project,
        folders,
        parent,
        reviewed: plan,
        allowOffline,
        jobId,
        progress,
      });
      setOutput(output);
    } catch (err) {
      setError(errorMessage(err));
      setPlan(null);
      setAllow(false);
    } finally {
      active = false;
      setJob("");
      setStopping(false);
    }
  };
  const cancel = async () => {
    if (stopping || !job) return;
    setStopping(true);
    try {
      await invoke("cancel_archive", { jobId: job });
    } catch (err) {
      setError(errorMessage(err));
      setStopping(false);
    }
  };
  const percent = plan && plan.bytes ? Math.min(100, Math.round((event.bytes * 100) / plan.bytes)) : 0;
  return (
    <MediaPanel
      {...props}
      locked={!!job}
      title="整理便携工程"
      description="收集所有分集与剪辑方案引用的原片，包括候选版本和静音配乐。当前工作台仍编辑原工程。"
    >
      {status}
      {output ? (
        <div className="p-7">
          <h3 className="flex gap-2 items-center text-emerald-300 text-base mb-3">
            <CheckCircle2 size={19} />
            便携工程已生成
          </h3>
          <p className="mb-3 text-slate-300">
            已整理 {count} 个原文件。请移动整个文件夹，在目标电脑上打开其中的工程文件。
          </p>
          <p className="rounded bg-surface-950 p-3 break-all select-text text-indigo-200">{output}</p>
          {!!missing && (
            <p className="mt-3 text-amber-300">保留了 {missing} 个离线引用，可通过「素材管理」重连。</p>
          )}
          <div className="mt-5 flex justify-end">
            <button className={primary} onClick={props.close}>
              完成
            </button>
          </div>
        </div>
      ) : job ? (
        <div className="p-7">
          <div className="flex justify-between items-baseline mb-3 text-sm">
            <span>{stopping ? "正在取消，等待清理…" : "正在整理便携工程"}</span>
            <span className="tabular-nums">{percent}%</span>
          </div>
          <div
            role="progressbar"
            aria-label="复制进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-2 bg-surface-700 rounded-full overflow-hidden"
          >
            <div className="h-full bg-indigo-400 rounded-full" style={{ width: percent + "%" }} />
          </div>
          <div className="flex gap-3 justify-between mt-2 text-slate-400">
            <span className="truncate">{event.name}</span>
            <span className="shrink-0">
              {size(event.bytes)} / {size(plan?.bytes ?? 0)} · {event.completed} / {count} 个文件
            </span>
          </div>
          <div className="mt-6 flex justify-between items-center">
            <p className="text-slate-400">请保持磁盘连接，取消后会尝试清理本次创建的文件。</p>
            <button disabled={stopping} className={action} onClick={cancel}>
              取消整理
            </button>
          </div>
        </div>
      ) : plan ? (
        <div className="flex flex-col min-h-0">
          <div className="px-5 py-4">
            <h3 className="font-medium text-sm">
              整理预检 · {count} 个原文件 · {missing} 个离线 · 略过 {plan.unused} 个未引用记录
            </h3>
            <p className={"mt-2 " + (low ? "text-rose-300" : "text-slate-300")}>
              预计占用 {size(plan.bytes)} ·{" "}
              {plan.available == null ? "无法读取可用空间，请手动确认" : "可用 " + size(plan.available)}
              {low && " · 空间不足，请更换目标目录"}
            </p>
            <p className="text-slate-400 mt-2 break-all select-text">新建目录 · {plan.folder}</p>
          </div>
          <div className="border-y overflow-auto bg-surface-950 min-h-0 max-h-[46vh]">
            {!plan.entries.length && (
              <p className="p-5 text-slate-400">当前工程没有引用素材，将仅保存工程文件。</p>
            )}
            {[...plan.entries]
              .sort((a, b) => Number(!!b.reason) - Number(!!a.reason))
              .map((entry) => (
                <div className="flex items-start gap-3 px-5 py-3 border-b" key={entry.relative}>
                  <div className="min-w-0 flex-1 select-text">
                    <p className="break-all">{entry.source || "来源路径为空"}</p>
                    <p className="text-slate-400 mt-1 break-all">
                      → {entry.relative}{" "}
                      {entry.references > 1 && " · 合并 " + entry.references + " 条素材记录"}
                    </p>
                  </div>
                  {entry.reason ? (
                    <span className="text-amber-300">离线 · {entry.reason}</span>
                  ) : (
                    <span className="text-slate-300 tabular-nums">{size(entry.bytes)}</span>
                  )}
                </div>
              ))}
          </div>
          {!!missing && (
            <label className="flex items-center gap-2 text-amber-300 px-5 pt-3">
              <input
                type="checkbox"
                className="accent-indigo-500"
                checked={allowOffline}
                onChange={(e) => setAllow(e.target.checked)}
              />
              允许保留离线引用，缺少的原片需在新电脑上重新指定
            </label>
          )}
          <div className="flex gap-2 justify-end p-4">
            <button
              className={action}
              onClick={() => {
                setPlan(null);
                setError("");
              }}
            >
              调整目录
            </button>
            <button className={primary} onClick={write} disabled={low || (!!missing && !allowOffline)}>
              <Archive size={14} />
              确认整理
            </button>
          </div>
        </div>
      ) : (
        <div className="min-h-0 overflow-auto p-5 space-y-5">
          <section>
            <div className="flex justify-between gap-2 items-center">
              <h3 className="text-sm font-medium">1 · 允许收集哪些原片</h3>
              <button className={action} disabled={!desktop || !!busy} onClick={() => pick(true)}>
                <FolderPlus size={14} />
                添加来源目录
              </button>
            </div>
            <p className="text-slate-400 mt-2 leading-5">
              只选择你核实过的素材目录。工程引用的文件必须位于这些目录或子目录内。打开他人的工程时，请避免选择整个主目录或磁盘。
            </p>
            <div className="rounded-md bg-surface-950 mt-3 overflow-auto max-h-36">
              {!folders.length && (
                <p className="text-slate-400 p-4 text-center">尚未选择来源，所有原片将视为离线。</p>
              )}
              {folders.map((f) => (
                <div key={f} className="flex gap-3 items-center p-3 border-b">
                  <span className="break-all flex-1 select-text">{f}</span>
                  <button
                    className="text-slate-400 hover:text-white"
                    title={"移除 " + f}
                    disabled={!!busy}
                    onClick={() => setFolders(folders.filter((x) => x !== f))}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          </section>
          <section>
            <div className="flex gap-2 justify-between items-center">
              <h3 className="font-medium text-sm">2 · 在哪里新建副本</h3>
              <button className={action} disabled={!desktop || !!busy} onClick={() => pick(false)}>
                <FolderOpen size={14} />
                选择目标目录
              </button>
            </div>
            <p className="mt-2 text-slate-400 leading-5">
              副本包含当前尚未保存的修改。自动新建独立文件夹，重名时追加编号。仅收集原片，缩略图和缓存会略过。
            </p>
            {parent && (
              <p className="mt-3 p-3 rounded-md bg-surface-950 break-all select-text">{parent}</p>
            )}
          </section>
          <div className="flex items-center gap-3 justify-between pt-4 border-t">
            <span className="text-slate-400">
              {desktop ? "预检只读取路径、文件状态和可用空间。" : "整理本地文件需要桌面版。"}
            </span>
            <button className={primary} disabled={!desktop || !!busy || !parent} onClick={inspect}>
              预检便携工程
            </button>
          </div>
        </div>
      )}
    </MediaPanel>
  );
}
