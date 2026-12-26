import { useEffect, useRef, useState } from "react";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import { formatTimecode } from "../lib/time";
import { mapSrtToShots, parseSrt } from "../lib/srt";

export function EpisodeScript({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const project = useWorkbenchStore((s) => s.project);
  const updateShotText = useWorkbenchStore((s) => s.updateShotText);
  const applyDialogueBatch = useWorkbenchStore((s) => s.applyDialogueBatch);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const shots = assembleEpisode(project);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const importSrt = async (chosen: File) => {
    const cues = parseSrt(await chosen.text());
    if (!cues.length) {
      showToast("error", "没有读到有效的 SRT 字幕。");
      return;
    }
    const mapped = mapSrtToShots(cues, shots);
    applyDialogueBatch(mapped.map((row) => ({ shotId: row.shotId, text: row.text, subtitle: true })));
    showToast("success", `已导入 ${mapped.length} 条字幕到对应镜头，可撤销`);
  };

  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="本集台词"
      className="w-[min(860px,94vw)] rounded-xl border border-surface-700 bg-surface-900 text-slate-100 p-5 backdrop:bg-black/70 text-xs"
    >
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-semibold">本集台词与字幕</h2>
        <div className="flex items-center gap-2">
          <button
            className="px-2 py-1 rounded bg-surface-800"
            onClick={() => file.current?.click()}
          >
            导入 SRT
          </button>
          <button onClick={close}>关闭</button>
        </div>
      </div>
      <p className="text-slate-400 mb-3">
        在这里改完全集台词。导入 SRT 时，条数与镜头数相同则按顺序对应，否则按时间重叠最多的镜头写入。
      </p>
      <input
        ref={file}
        type="file"
        accept=".srt,text/plain"
        className="hidden"
        aria-label="选择 SRT 文件"
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          if (chosen) void importSrt(chosen);
          e.target.value = "";
        }}
      />
      <div className="max-h-[60vh] overflow-auto space-y-2">
        {shots.map((shot) => {
          const value = drafts[shot.shot_id] ?? shot.dialogue_text;
          return (
            <div key={shot.shot_id} className="rounded-lg bg-surface-950 p-3">
              <div className="flex items-center gap-3 mb-2 text-slate-400">
                <strong className="text-slate-100">{shot.title}</strong>
                <span className="font-mono">
                  {formatTimecode(shot.timeline_start_us)} · {formatTimecode(shot.duration_us)}
                </span>
                <label className="ml-auto flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={shot.subtitle_enabled}
                    onChange={(e) => updateShotText(shot.shot_id, { subtitle_enabled: e.target.checked })}
                  />
                  显示字幕
                </label>
              </div>
              <textarea
                aria-label={`${shot.title} 台词`}
                rows={2}
                value={value}
                onChange={(e) => setDrafts((cur) => ({ ...cur, [shot.shot_id]: e.target.value }))}
                onBlur={() => {
                  if (value !== shot.dialogue_text) updateShotText(shot.shot_id, { dialogue_text: value });
                }}
                className="w-full bg-surface-900 border border-surface-700 rounded px-2 py-1.5 text-slate-100 outline-none"
              />
            </div>
          );
        })}
      </div>
    </dialog>
  );
}
