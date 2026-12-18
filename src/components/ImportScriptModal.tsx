import { FileSpreadsheet, X } from "lucide-react";
import { useState } from "react";
import { isTauriEnv, parseStoryboardScript } from "../lib/api";
import { uid } from "../lib/time";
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

function fallbackParseLocal(raw: string): Scene[] {
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^\|[\s-:|]+\|$/.test(l));
  const shots = lines.map((line, i) => ({
    id: uid(),
    number: i + 1,
    title: `镜头 ${i + 1}`,
    picture_description: "",
    dialogue_text: line.replace(/^\|+|\|+$/g, "").trim(),
    picture_takes: [],
    active_picture_id: null,
    voice_takes: [],
    active_voice_id: null,
    subtitle_enabled: true,
    fallback_duration_us: 3_000_000,
  }));
  return [{ id: uid(), number: 1, title: "第 1 场", shots }];
}

export function ImportScriptModal({ open, onClose }: ImportScriptModalProps) {
  const [text, setText] = useState(SAMPLE_SCRIPT);
  const replaceEpisodeScenes = useWorkbenchStore((s) => s.replaceEpisodeScenes);
  const showToast = useWorkbenchStore((s) => s.showToast);

  if (!open) return null;

  const handleApply = async () => {
    try {
      const scenes = isTauriEnv()
        ? await parseStoryboardScript(text)
        : fallbackParseLocal(text);
      if (scenes.length === 0) {
        showToast("error", "未识别出任何镜头，请检查粘贴内容。");
        return;
      }
      replaceEpisodeScenes(scenes);
      const count = scenes.reduce((acc, s) => acc + s.shots.length, 0);
      showToast("success", `已批量生成 ${scenes.length} 场、共 ${count} 个分镜！`);
      onClose();
    } catch (err) {
      showToast("error", `解析失败：${String(err)}`);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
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
            直接从飞书文档、Excel、Notion 或 AI 生成的剧本中粘贴表格（支持 Markdown 表格、Tab 分隔、逗号分隔或纯换行台词），一键生成整集的场次与镜头骨架。
          </p>
          <textarea
            rows={10}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full bg-surface-950 border border-surface-700 rounded-lg p-3 font-mono text-xs text-slate-100 outline-none focus:border-indigo-500"
          />
        </div>

        <div className="px-4 py-3 border-t border-surface-700 bg-surface-950/60 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded text-xs text-slate-300 hover:bg-surface-800 transition"
          >
            取消
          </button>
          <button
            onClick={handleApply}
            className="px-4 py-1.5 rounded text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition"
          >
            解析并生成分镜
          </button>
        </div>
      </div>
    </div>
  );
}
