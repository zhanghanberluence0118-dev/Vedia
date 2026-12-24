import { FileSpreadsheet, X } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { isTauriEnv, parseStoryboardScript, errorMessage } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Scene } from "../types/vedia";

interface ImportScriptModalProps {
  open: boolean;
  onClose: () => void;
}

const SAMPLE_SCRIPT = `| 场次 | 镜头 | 画面描述 | 台词 |
| --- | --- | --- | --- |
| 第1场 霓虹雨夜 | 镜头1 | 雨夜街道全景，霓虹倒映在水洼里 | 今夜的雨，比三年前更大。 |
| 第1场 霓虹雨夜 | 镜头2 | 主角转身特写，眼神冰冷 | 你迟到了整整三分钟。 |
| 第2场 咖啡馆内 | 镜头1 | 桌上放着牛皮纸袋，特写推进 | 东西我带来了，先验货。 |`;

export function ImportScriptModal({ open, onClose }: ImportScriptModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  const [text, setText] = useState(SAMPLE_SCRIPT);
  const replaceEpisodeScenes = useWorkbenchStore((s) => s.replaceEpisodeScenes);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const episode = useWorkbenchStore((s) =>
    s.project.episodes.find((e) => e.id === s.project.active_episode_id),
  );
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [error, setError] = useState("");
  const [append, setAppend] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const hasWork = episode?.scenes.some((sc) =>
    sc.shots.some((s) => s.picture_takes.length || s.voice_takes.length || s.review_marks?.length),
  );
  useEffect(() => {
    setConfirmed(false);
    setAppend(Boolean(hasWork));
  }, [open, hasWork]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setScenes([]);
    setError("");
    setConfirmed(false);
    const timer = setTimeout(async () => {
      if (!isTauriEnv()) {
        setError("请在 Vedia 桌面应用中解析分镜表。");
        return;
      }
      try {
        const next = await parseStoryboardScript(text);
        if (active) setScenes(next);
      } catch (err) {
        if (active) setError(errorMessage(err));
      }
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [text, open]);
  if (!open) return null;

  const count = scenes.reduce((n, sc) => n + sc.shots.length, 0);
  const handleApply = () => {
    if (!count || !episode) return;
    if (!append && hasWork && !confirmed) {
      setConfirmed(true);
      return;
    }
    const previous = append ? episode.scenes : [];
    replaceEpisodeScenes([
      ...previous,
      ...scenes.map((scene, i) => ({ ...scene, number: previous.length + i + 1 })),
    ]);
    const first = scenes[0].shots[0];
    if (first) useWorkbenchStore.getState().selectShot(first.id);
    showToast("success", `已导入 ${scenes.length} 场、${count} 镜 · 可撤销`);
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      onCancel={onClose}
      aria-label="批量导分镜"
      className="bg-transparent text-slate-100 backdrop:bg-black/70 backdrop:backdrop-blur-sm w-full max-w-2xl"
    >
      <div className="w-full max-w-2xl bg-surface-900 border border-surface-700 rounded-xl shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-surface-700 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">批量导入分镜表</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <p className="text-xs text-slate-400 leading-relaxed">
            直接从飞书文档、Excel、Notion 或 AI 生成的剧本中粘贴表格（支持 Markdown 表格、Tab
            分隔、逗号分隔或纯换行台词），一键生成整集的场次与镜头骨架。
          </p>
          <textarea
            rows={7}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full bg-surface-950 border border-surface-700 rounded-lg p-3 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500"
          />
          <div className="flex items-center gap-4 text-xs">
            <span className="text-indigo-300 flex-1">
              {error || (count ? `识别到 ${scenes.length} 场 · ${count} 镜` : "请粘贴分镜内容")}
            </span>
            <label>
              <input
                type="radio"
                name="import"
                checked={append}
                onChange={() => {
                  setAppend(true);
                  setConfirmed(false);
                }}
              />{" "}
              追加到本集
            </label>
            <label>
              <input
                type="radio"
                name="import"
                checked={!append}
                onChange={() => setAppend(false)}
              />{" "}
              替换本集分镜
            </label>
          </div>
          {count > 0 && (
            <div className="max-h-28 overflow-y-auto text-xs text-slate-400">
              {scenes.map((sc) => (
                <div key={sc.id} className="py-1 truncate">
                  {sc.title} · {sc.shots.length} 镜　
                  {sc.shots[0]?.dialogue_text || sc.shots[0]?.picture_description}
                </div>
              ))}
            </div>
          )}
          {confirmed && (
            <p className="text-amber-300 text-xs">
              替换会移除本集已有镜头、批注及版本关联。原文件保留，操作可撤销。
            </p>
          )}
        </div>

        <div className="px-4 py-3 border-t border-surface-700 bg-surface-950/60 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded text-xs text-slate-300 hover:bg-surface-800 transition"
          >
            取消
          </button>
          <button
            disabled={!count}
            onClick={handleApply}
            className="disabled:opacity-40 px-4 py-1.5 rounded text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition"
          >
            {confirmed ? "确认替换" : append ? "追加分镜" : "导入分镜"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
