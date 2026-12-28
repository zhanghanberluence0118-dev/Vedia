import { useEffect, useRef, useState } from "react";
import { FilePlus2, History, Save, Trash2, X } from "lucide-react";
import type { Draft } from "../lib/recovery";
import type { SnapshotInfo } from "../types/vedia";

interface Props {
  drafts: Draft[];
  last: number;
  failed: boolean;
  path: string | null;
  close: () => void;
  deliver: (kind: "srt" | "csv") => void;
  create: () => void;
  saveAs: () => void;
  restore: (draft: Draft) => void;
  remove: (id: string) => void;
  snapshots: SnapshotInfo[];
  lastSnapshot: number;
  snapshotFailed: boolean;
  restoreSnapshot: (snapshot: SnapshotInfo) => void;
  clearSnapshots: () => void;
}

export function ProjectMenu({
  drafts,
  last,
  failed,
  path,
  close,
  create,
  saveAs,
  restore,
  remove,
  deliver,
  snapshots,
  lastSnapshot,
  snapshotFailed,
  restoreSnapshot,
  clearSnapshots,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [deleting, setDeleting] = useState("");
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="工程管理"
      className="bg-surface-900 text-slate-100 rounded-xl border border-surface-700 w-[510px] p-5 backdrop:bg-black/70 text-xs whitespace-normal"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">工程管理</h2>
        <button title="关闭工程面板" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <p className="text-slate-400 break-all my-3">{path ?? "当前工程尚未保存到文件"}</p>
      <div className="flex gap-3 mb-6">
        <button className="flex items-center gap-2 p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={create}>
          <FilePlus2 size={15} />
          新建空白工程
        </button>
        <button className="flex items-center gap-2 p-3 rounded bg-indigo-600 hover:bg-indigo-500" onClick={saveAs}>
          <Save size={15} />
          另存为…
        </button>
      </div>
      <h3 className="text-sm font-semibold border-t pt-4">本集交付</h3>
      <p className="text-slate-400 mt-2">无需编码视频。清单包含镜头时间、台词、选用文件名和备注。</p>
      <div className="flex gap-3 my-4">
        <button className="p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={() => deliver("srt")}>
          导出字幕 SRT
        </button>
        <button className="p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={() => deliver("csv")}>
          导出分镜清单 CSV
        </button>
      </div>
      <h3 className="flex items-center gap-2 font-semibold text-sm border-t pt-4">
        <History size={15} />
        工程防崩快照
      </h3>
      <p className="text-slate-400 mt-2 mb-3 leading-relaxed">
        编辑时按节流写入轻量 `.vedia.json` 快照，只保存工程 JSON，不复制媒体。最多保留 5 份，超出后自动淘汰最旧快照。
      </p>
      {snapshotFailed && <p className="text-amber-300">快照写入失败，请手动保存工程。</p>}
      {!!lastSnapshot && (
        <p className="text-emerald-300">最近快照于 {new Date(lastSnapshot).toLocaleTimeString()}</p>
      )}
      <div className="mt-3 max-h-40 overflow-auto space-y-2" aria-label="快照列表">
        {!snapshots.length && (
          <p className="text-slate-400 p-4 text-center rounded bg-surface-950">还没有可恢复的工程快照</p>
        )}
        {snapshots.map((snapshot) => (
          <div key={snapshot.id} className="flex items-center gap-3 rounded-lg bg-surface-950 p-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm truncate">{snapshot.project_name || "未命名工程"}</p>
              <p className="text-slate-400 mt-1">
                {new Date(snapshot.created_at).toLocaleString()} · {(snapshot.bytes / 1024).toFixed(1)} KB
              </p>
            </div>
            <button className="text-indigo-300" onClick={() => restoreSnapshot(snapshot)}>
              恢复快照
            </button>
          </div>
        ))}
      </div>
      {!!snapshots.length && (
        <div className="mt-3">
          {clearing ? (
            <div className="flex gap-3">
              <button onClick={() => setClearing(false)}>取消</button>
              <button
                className="text-rose-300"
                onClick={() => {
                  clearSnapshots();
                  setClearing(false);
                }}
              >
                确认清理全部快照
              </button>
            </div>
          ) : (
            <button className="text-rose-300" onClick={() => setClearing(true)}>
              一键清理全部快照
            </button>
          )}
        </div>
      )}
      <h3 className="flex items-center gap-2 font-semibold text-sm border-t pt-4 mt-4">
        <History size={15} />
        本机恢复草稿
      </h3>
      <p className="text-slate-400 mt-2 mb-3 leading-relaxed">
        桌面版在停笔约 2 秒后记录未保存的修改，连续编辑时约每 10 秒记录一次。草稿只含工程数据和素材路径。恢复后需要另行保存。
      </p>
      {failed && <p className="text-amber-300">本机恢复存储异常，请手动保存工程。</p>}
      {!!last && <p className="text-emerald-300">本次编辑最近备份于 {new Date(last).toLocaleTimeString()}</p>}
      <div className="mt-3 max-h-64 overflow-auto space-y-2">
        {!drafts.length && (
          <p className="text-slate-400 p-4 text-center rounded bg-surface-950">没有其他待恢复的草稿</p>
        )}
        {drafts.map((d) => (
          <div key={d.id} className="flex items-center gap-3 rounded-lg bg-surface-950 p-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm truncate">{d.project.name || "未命名工程"}</p>
              <p className="text-slate-400 mt-1">
                {new Date(d.timestamp).toLocaleString()} · {d.project.episodes.length} 集
              </p>
            </div>
            {deleting === d.id ? (
              <>
                <button onClick={() => setDeleting("")}>取消</button>
                <button className="text-rose-300" onClick={() => remove(d.id)}>
                  确认删除草稿
                </button>
              </>
            ) : (
              <>
                <button className="text-indigo-300" onClick={() => restore(d)}>
                  恢复副本
                </button>
                <button title="删除草稿" onClick={() => setDeleting(d.id)}>
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
        ))}
      </div>
    </dialog>
  );
}
