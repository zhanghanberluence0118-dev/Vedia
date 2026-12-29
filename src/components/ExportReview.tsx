import type { Project } from "../types/vedia";
import { assembleEpisode } from "../store/useWorkbenchStore";
import { episodeLength, markedBounds } from "../lib/transport";
import { formatTimecode } from "../lib/time";
import type { ReviewItem } from "../lib/director";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage, isTauriEnv, pickAndProbeMedia } from "../lib/api";
import { offlineIds } from "../lib/projectMedia";
import { replacementFor } from "../lib/mediaManager";
import { requiredSourceLength, reviewEpisode } from "../lib/review";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

export function ExportReview({
  mp4,
  cancel,
  proceed,
  inspect,
}: {
  cancel: () => void;
  mp4: boolean;
  proceed: (output: Project, range?: { startUs: number; endUs: number }) => void;
  inspect: (item: ReviewItem) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const project = useWorkbenchStore((s) => s.project);
  const { selectShot, relinkAsset } = useWorkbenchStore.getState();
  const [missing, setMissing] = useState<Set<string> | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);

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
      : Promise.resolve(offlineIds(project));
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
      if (!dialog.current?.open || useWorkbenchStore.getState().project !== project) return;
      const replacement = replacementFor(asset, files[0]);
      if (replacement.kind !== asset.kind) throw new Error("请选择与原素材相同类型的文件。");
      if (asset.has_audio && !replacement.has_audio) throw new Error("候选文件缺少必需的音轨。");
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

  const marks = useWorkbenchStore((s) => s.marks);
  const total = episodeLength(assembleEpisode(project));
  const bounds = markedBounds(marks, total);
  const [selection, selectRange] = useState(false);
  const [size, setSize] = useState(0);
  const [subtitle, includeSubtitle] = useState(true);
  const range = mp4 && selection && bounds ? bounds : undefined;
  const { width, height } = project.settings;
  const ratio = size ? Math.min(1, size / Math.min(width, height)) : 1;
  const even = (x: number) => Math.max(2, 2 * Math.round((x * ratio) / 2));
  const w = size ? even(width) : width,
    h = size ? even(height) : height;
  function exportNow() {
    if (!mp4) return proceed(project);
    const output = { ...project, settings: { ...project.settings, width: w, height: h } };
    if (!subtitle)
      output.episodes = project.episodes.map((ep) =>
        ep.id !== project.active_episode_id
          ? ep
          : {
              ...ep,
              scenes: ep.scenes.map((scene) => ({
                ...scene,
                shots: scene.shots.map((shot) => ({ ...shot, subtitle_enabled: false })),
              })),
            },
      );
    proceed(output, range);
  }
  const issues = reviewEpisode(project, missing ?? new Set(), range, mp4, subtitle);
  const blocked = !missing || working || issues.some((issue) => issue.blocking);
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!working) cancel();
      }}
      className="w-[510px] rounded-xl border border-surface-700 bg-surface-900 text-slate-200 shadow-xl backdrop:bg-black/70 p-5"
    >
      <h2 className="font-semibold mb-3">出片检查</h2>
      {mp4 && (
        <div className="rounded-lg bg-surface-950 p-3 mb-3 space-y-3 text-xs">
          <div className="flex gap-3 items-center">
            <label className="flex items-center gap-1">
              <input type="radio" name="range" checked={!range} onChange={() => selectRange(false)} />
              整集
            </label>
            <label className="flex items-center gap-1" title="用 I / O 标记导出范围">
              <input
                type="radio"
                name="range"
                disabled={!bounds}
                checked={!!range}
                onChange={() => selectRange(true)}
              />
              标记区间
            </label>
            <span className="ml-auto text-slate-400 font-mono">
              {range
                ? formatTimecode(range.startUs) + " – " + formatTimecode(range.endUs)
                : formatTimecode(total)}
            </span>
          </div>
          <div className="flex gap-3 items-center">
            <select
              value={size}
              onChange={(e) => setSize(+e.target.value)}
              className="bg-surface-800 rounded p-1.5"
              aria-label="输出尺寸"
            >
              <option value={0}>工程原尺寸</option>
              {[720, 540]
                .filter((s) => s < Math.min(width, height))
                .map((s) => (
                  <option key={s} value={s}>
                    审片 · 短边 {s}
                  </option>
                ))}
            </select>
            <span className="text-slate-400">
              {w} × {h}
            </span>
            <label className="ml-auto flex items-center gap-1">
              <input
                type="checkbox"
                checked={subtitle}
                onChange={(e) => includeSubtitle(e.target.checked)}
              />
              附带 SRT 字幕
            </label>
          </div>
        </div>
      )}
      <div className="max-h-[42vh] overflow-y-auto space-y-2">
        {!missing && !error && <p className="text-xs">正在核对本地素材…</p>}
        {missing && !issues.length && (
          <p className="text-sm text-emerald-300">当前范围未发现缺失画面、文件或配音超长问题。</p>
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
          onClick={exportNow}
          className="px-3 py-2 bg-indigo-600 rounded disabled:opacity-40"
        >
          {blocked ? "请先处理缺失项" : issues.length ? "仍然导出" : "继续导出"}
        </button>
      </div>
    </dialog>
  );
}
