import { useMemo, useRef, useState, useEffect } from "react";
import { inspectAlignment, type AlignMode } from "../lib/align";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

export function DurationAlign({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const project = useWorkbenchStore((s) => s.project);
  const applyAlignments = useWorkbenchStore((s) => s.applyAlignments);
  const updateProjectMeta = useWorkbenchStore((s) => s.updateProjectMeta);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const [mode, setMode] = useState<AlignMode>("picture_to_voice");
  const [skipManual, setSkipManual] = useState(true);
  const rows = useMemo(() => inspectAlignment(project, mode, skipManual), [project, mode, skipManual]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const fade = project.settings.audio_fade_ms ?? 20;

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const selected = rows.filter((row) => row.applicable && (picked[row.shotId] ?? true));

  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="音画时长对齐"
      className="w-[min(760px,92vw)] rounded-xl border border-surface-700 bg-surface-900 text-slate-100 p-5 backdrop:bg-black/70 text-xs"
    >
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-semibold">音画时长对齐</h2>
        <button onClick={close}>关闭</button>
      </div>
      <p className="text-slate-400 mb-3 leading-relaxed">
        一次处理本集所有镜头。默认跳过已经手动裁过的画面，避免覆盖精修。源片不够长时只延到素材尽头。
      </p>
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <label className="flex items-center gap-1">
          <input
            type="radio"
            checked={mode === "picture_to_voice"}
            onChange={() => setMode("picture_to_voice")}
          />
          画面跟配音
        </label>
        <label className="flex items-center gap-1">
          <input
            type="radio"
            checked={mode === "voice_to_picture"}
            onChange={() => setMode("voice_to_picture")}
          />
          配音裁到画面
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={skipManual} onChange={(e) => setSkipManual(e.target.checked)} />
          跳过已手动裁剪
        </label>
        <label className="flex items-center gap-2 ml-auto">
          导出微淡化
          <input
            aria-label="导出微淡化毫秒"
            type="number"
            min={0}
            max={80}
            value={fade}
            onChange={(e) => updateProjectMeta({ audio_fade_ms: Number(e.target.value) })}
            className="w-16 bg-surface-950 border border-surface-700 rounded px-2 py-1"
          />
          ms
        </label>
      </div>
      <div className="max-h-[50vh] overflow-auto border border-surface-700 rounded">
        <table className="w-full text-left">
          <thead className="bg-surface-950 text-slate-400">
            <tr>
              <th className="p-2">选用</th>
              <th className="p-2">镜头</th>
              <th className="p-2">画面</th>
              <th className="p-2">配音</th>
              <th className="p-2">处理</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.shotId} className="border-t border-surface-800">
                <td className="p-2">
                  <input
                    type="checkbox"
                    disabled={!row.applicable}
                    checked={row.applicable && (picked[row.shotId] ?? true)}
                    onChange={(e) => setPicked((cur) => ({ ...cur, [row.shotId]: e.target.checked }))}
                  />
                </td>
                <td className="p-2">{row.title}</td>
                <td className="p-2 font-mono">{row.pictureUs === null ? "—" : formatTimecode(row.pictureUs)}</td>
                <td className="p-2 font-mono">{row.voiceUs === null ? "—" : formatTimecode(row.voiceUs)}</td>
                <td className="p-2 text-slate-300">{row.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex justify-end gap-2 mt-4">
        <button onClick={close}>取消</button>
        <button
          className="px-3 py-1.5 rounded bg-indigo-600 disabled:opacity-40"
          disabled={!selected.length}
          onClick={() => {
            applyAlignments(
              selected.map((row) => ({
                shotId: row.shotId,
                pictureOut: row.nextPictureOut,
                voiceOut: row.nextVoiceOut,
              })),
            );
            showToast("success", `已对齐 ${selected.length} 个镜头，可撤销`);
            close();
          }}
        >
          应用 {selected.length} 项
        </button>
      </div>
    </dialog>
  );
}
