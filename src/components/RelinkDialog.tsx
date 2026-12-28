import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, pickAndProbeMedia, pickAndProbeMixed } from "../lib/api";
import { fileStem } from "../lib/pairing";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

export function RelinkDialog({
  open,
  assetId,
  onClose,
}: {
  open: boolean;
  assetId?: string | null;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const project = useWorkbenchStore((s) => s.project);
  const missingAssetIds = useWorkbenchStore((s) => s.missingAssetIds);
  const relinkAsset = useWorkbenchStore((s) => s.relinkAsset);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open) el.showModal();
    else if (el.open) el.close();
  }, [open]);

  const targets = useMemo(() => {
    if (assetId) return project.assets.filter((asset) => asset.id === assetId);
    const missing = new Set(missingAssetIds);
    const listed = project.assets.filter((asset) => missing.has(asset.id));
    return listed.length ? listed : project.assets;
  }, [assetId, missingAssetIds, project.assets]);

  async function relinkOne(id: string) {
    const asset = project.assets.find((item) => item.id === id);
    if (!asset) return;
    setWorking(true);
    setError("");
    try {
      const files = await pickAndProbeMedia(asset.kind === "audio" ? "audio" : "video", false);
      if (!files.length) return;
      const replacement = files[0];
      if (replacement.kind !== asset.kind && !(asset.kind !== "audio" && replacement.kind !== "audio")) {
        throw new Error("请选择与原素材相同类型的文件。");
      }
      const messages = relinkAsset(id, replacement);
      showToast(messages.length ? "info" : "success", messages[0] ?? `已重链 ${asset.file_name}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setWorking(false);
    }
  }

  async function relinkFolder() {
    setWorking(true);
    setError("");
    try {
      const files = await pickAndProbeMixed(true);
      if (!files.length) return;
      const byName = new Map(files.map((file) => [file.file_name.toLowerCase(), file]));
      const byStem = new Map(files.map((file) => [fileStem(file.file_name).toLowerCase(), file]));
      let linked = 0;
      const notes: string[] = [];
      for (const asset of targets) {
        const replacement =
          byName.get(asset.file_name.toLowerCase()) ?? byStem.get(fileStem(asset.file_name).toLowerCase());
        if (!replacement) continue;
        if (replacement.kind !== asset.kind && !(asset.kind !== "audio" && replacement.kind !== "audio")) {
          continue;
        }
        notes.push(...relinkAsset(asset.id, replacement));
        linked += 1;
      }
      showToast(
        linked ? "success" : "info",
        linked
          ? `已按目录重链 ${linked} 个素材${notes.length ? "，部分裁剪已夹紧" : ""}`
          : "目录中没有找到同名素材。",
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setWorking(false);
    }
  }

  if (!open) return null;

  return (
    <dialog
      ref={dialog}
      aria-label="素材替换与重链"
      onCancel={onClose}
      className="w-[520px] rounded-xl border border-surface-700 bg-surface-900 text-slate-100 p-5 backdrop:bg-black/70 text-xs"
    >
      <h2 className="text-base font-semibold mb-2">素材替换与缺失重链</h2>
      <p className="text-slate-400 mb-3 leading-relaxed">
        重链会保留原镜头裁剪、字幕、音量、转场参数和备注。新文件更短时会安全夹紧并提示。
      </p>
      <div className="max-h-[46vh] overflow-auto space-y-2">
        {targets.map((asset) => (
          <div key={asset.id} className="flex items-center gap-2 bg-surface-950 p-2 rounded">
            <div className="flex-1 min-w-0">
              <p className="truncate">{asset.file_name}</p>
              <p className="text-slate-500 truncate">{asset.source_path}</p>
            </div>
            {missingAssetIds.includes(asset.id) && <span className="text-rose-300">缺失</span>}
            <button
              disabled={working}
              className="text-indigo-300"
              onClick={() => void relinkOne(asset.id)}
            >
              重新定位
            </button>
          </div>
        ))}
        {!targets.length && <p className="text-slate-500">当前没有可重链的素材。</p>}
      </div>
      {error && (
        <p role="alert" className="text-rose-300 mt-3">
          {error}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button disabled={working} onClick={() => void relinkFolder()} className="px-3 py-2 rounded bg-surface-800">
          按目录批量重链
        </button>
        <button disabled={working} onClick={onClose} className="px-3 py-2">
          关闭
        </button>
      </div>
    </dialog>
  );
}
