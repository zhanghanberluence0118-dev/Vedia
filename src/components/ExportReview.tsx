import type { ReviewItem } from "../lib/director";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage, isTauriEnv, pickAndProbeMedia } from "../lib/api";
import {
  EXPORT_PRESETS,
  browserMissingMedia,
  estimateExport,
  formatBitrate,
  formatBytes,
  resolvePreset,
} from "../lib/presets";
import { requiredSourceLength, reviewEpisode } from "../lib/review";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

export function ExportReview({
  cancel,
  proceed,
  inspect,
  showPresets = false,
}: {
  cancel: () => void;
  proceed: (presetId: string) => void;
  inspect: (item: ReviewItem) => void;
  showPresets?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const project = useWorkbenchStore((s) => s.project);
  const { selectShot, relinkAsset } = useWorkbenchStore.getState();
  const [missing, setMissing] = useState<Set<string> | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [presetId, setPresetId] = useState(project.settings.export_preset || "vertical_1080");

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  useEffect(() => {
    let active = true;
    setMissing(null);
    const check = isTauriEnv()
      ? invoke<string[]>("missing_assets", { project })
      : Promise.resolve(browserMissingMedia(project).map((item) => item.asset_id));
    check
      .then((ids) => {
        if (active) setMissing(new Set(ids));
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [project]);

  async function relink(id: string) {
    const asset = project.assets.find((a) => a.id === id);
    if (!asset) return;
    setWorking(true);
    setError("");
    try {
      const files = await pickAndProbeMedia(asset.kind === "audio" ? "audio" : "video", false);
      if (!files.length) return;
      const replacement = files[0];
      if (replacement.kind !== asset.kind) throw new Error("请选择与原素材相同类型的文件。");
      const end = requiredSourceLength(project, id);
      if (replacement.duration_us < end)
        throw new Error(`新素材太短，至少需要 ${(end / 1e6).toFixed(3)} 秒才能保留裁剪。`);
      relinkAsset(id, replacement);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setWorking(false);
    }
  }

  const issues = reviewEpisode(project, missing ?? new Set());
  const blocked = !missing || working || issues.some((issue) => issue.blocking);
  const preset = resolvePreset(project, presetId);
  const estimate = estimateExport(project, presetId);
  const missingItems = issues.filter((issue) => issue.blocking);
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!working) cancel();
      }}
      className="w-[540px] rounded-xl border border-surface-700 bg-surface-900 text-slate-200 shadow-xl backdrop:bg-black/70 p-5"
    >
      <h2 className="font-semibold mb-3">出片检查</h2>
      {showPresets && (
        <div className="mb-4 space-y-2">
          <p className="text-xs text-slate-400">交付预设</p>
          <div className="grid gap-2">
            {EXPORT_PRESETS.map((item) => {
              const resolved = resolvePreset(project, item.id);
              return (
                <label
                  key={item.id}
                  className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs cursor-pointer ${
                    presetId === item.id ? "border-indigo-400 bg-indigo-500/10" : "border-surface-700 bg-surface-800"
                  }`}
                >
                  <input
                    type="radio"
                    name="export-preset"
                    className="mt-0.5"
                    checked={presetId === item.id}
                    onChange={() => setPresetId(item.id)}
                  />
                  <span>
                    <strong className="text-slate-100">{item.label}</strong>
                    <span className="block text-slate-400 mt-0.5">
                      {resolved.width}×{resolved.height} · {resolved.fps.replace("/1", "")} fps · {item.platforms}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
          <div aria-label="导出预估" className="rounded-lg bg-surface-950 p-3 text-xs text-slate-300 space-y-1">
            <p>
              预估时长 {formatTimecode(estimate.duration_us)} · {preset.width}×{preset.height}
            </p>
            <p>码率 {formatBitrate(estimate)}</p>
            <p>输出体积约 {formatBytes(estimate.estimated_bytes)}</p>
          </div>
        </div>
      )}
      <div className="max-h-[36vh] overflow-y-auto space-y-2">
        {!missing && !error && <p className="text-xs">正在核对本地素材…</p>}
        {missing && !issues.length && (
          <p className="text-sm text-emerald-300">当前集未发现缺失画面、文件或配音超长问题。</p>
        )}
        {missing && missingItems.length > 0 && (
          <p className="text-xs text-rose-300">缺失素材 {missingItems.length} 项，处理完成前不能导出。</p>
        )}
        {missing &&
          issues.map((issue, i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-2 bg-surface-800 p-3 rounded-lg text-xs"
            >
              <div className="min-w-0 break-words">
                <strong>{issue.label}</strong>
                <p className={issue.blocking ? "text-rose-300 mt-1" : "text-amber-200 mt-1"}>
                  {issue.detail}
                </p>
              </div>
              {issue.review ? (
                <button
                  className="text-indigo-300 shrink-0"
                  disabled={working}
                  onClick={() => {
                    if (issue.review) {
                      cancel();
                      inspect(issue.review);
                    }
                  }}
                >
                  查看批注
                </button>
              ) : issue.missingId ? (
                <button
                  disabled={working}
                  onClick={() => relink(issue.missingId!)}
                  className="text-indigo-300 shrink-0"
                >
                  重新指定
                </button>
              ) : (
                issue.shotId && (
                  <button
                    disabled={working}
                    onClick={() => {
                      selectShot(issue.shotId!);
                      cancel();
                    }}
                    className="text-indigo-300 shrink-0"
                  >
                    定位镜头
                  </button>
                )
              )}
            </div>
          ))}
      </div>
      {error && (
        <p role="alert" className="text-rose-300 text-xs mt-3">
          {error}
        </p>
      )}
      <div className="mt-5 flex gap-3 justify-end text-xs">
        <button autoFocus disabled={working} onClick={cancel} className="px-3 py-2">
          返回剪辑
        </button>
        <button
          disabled={blocked}
          onClick={() => proceed(presetId)}
          className="px-3 py-2 bg-indigo-600 rounded disabled:opacity-40"
        >
          {blocked ? "请先处理缺失项" : issues.length ? "仍然导出" : "继续导出"}
        </button>
      </div>
    </dialog>
  );
}
