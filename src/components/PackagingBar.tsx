import { SUBTITLE_PRESETS, subtitlePreset } from "../lib/subtitles";
import { maxTransitionUs, MIN_TRANSITION_US, transitionLabel } from "../lib/transitions";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { TransitionKind } from "../types/vedia";

export function PackagingBar() {
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);
  const updatePackaging = useWorkbenchStore((s) => s.updatePackaging);
  const updateShotTransition = useWorkbenchStore((s) => s.updateShotTransition);
  const assembled = assembleEpisode(project);
  const index = assembled.findIndex((shot) => shot.shot_id === selectedShotId);
  const current = assembled[index];
  const next = assembled[index + 1];
  const style = project.settings.subtitle_style;
  const maxUs = current && next ? maxTransitionUs(current.duration_us, next.duration_us) : 0;

  return (
    <div className="w-full max-w-3xl mt-2 px-3 py-2 rounded-lg bg-surface-900 border border-surface-700/80 text-[11px] text-slate-300 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            aria-label="安全框"
            checked={!!project.settings.safe_frame_enabled}
            onChange={(e) => updatePackaging({ safe_frame_enabled: e.target.checked })}
          />
          安全框
        </label>
        <select
          aria-label="安全框模式"
          className="bg-surface-800 rounded px-1.5 py-0.5"
          value={project.settings.safe_frame_mode ?? "auto"}
          onChange={(e) => updatePackaging({ safe_frame_mode: e.target.value })}
        >
          <option value="auto">跟随画幅</option>
          <option value="9:16">9:16 竖屏短剧</option>
          <option value="16:9">16:9 横屏</option>
        </select>
        <label className="flex items-center gap-1.5 ml-2">
          <input
            type="checkbox"
            aria-label="烧录字幕"
            checked={!!project.settings.burn_subtitles}
            onChange={(e) => updatePackaging({ burn_subtitles: e.target.checked })}
          />
          烧录字幕
        </label>
        <select
          aria-label="字幕样式预设"
          className="bg-surface-800 rounded px-1.5 py-0.5"
          value={style?.preset ?? "classic"}
          onChange={(e) => updatePackaging({ subtitle_style: subtitlePreset(e.target.value) })}
        >
          {SUBTITLE_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
          <option value="custom">自定义</option>
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1">
          字号
          <input
            aria-label="字幕字号"
            type="number"
            min={18}
            max={96}
            className="w-14 bg-surface-800 rounded px-1"
            value={style?.font_size ?? 42}
            onChange={(e) =>
              updatePackaging({
                subtitle_style: { preset: "custom", font_size: Number(e.target.value) },
              })
            }
          />
        </label>
        <select
          aria-label="字幕位置"
          className="bg-surface-800 rounded px-1.5 py-0.5"
          value={style?.position ?? "bottom"}
          onChange={(e) =>
            updatePackaging({ subtitle_style: { preset: "custom", position: e.target.value } })
          }
        >
          <option value="bottom">底部</option>
          <option value="lower_third">下三分之一</option>
          <option value="center">居中</option>
          <option value="top">顶部</option>
        </select>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            aria-label="字幕描边"
            checked={style?.outline ?? true}
            onChange={(e) =>
              updatePackaging({ subtitle_style: { preset: "custom", outline: e.target.checked } })
            }
          />
          描边
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            aria-label="字幕底框"
            checked={style?.background ?? true}
            onChange={(e) =>
              updatePackaging({
                subtitle_style: { preset: "custom", background: e.target.checked },
              })
            }
          />
          底框
        </label>
      </div>
      {current && next && (
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {current.title} → {next.title}
          </span>
          <select
            aria-label="镜头转场"
            className="bg-surface-800 rounded px-1.5 py-0.5"
            value={current.transition_out.kind}
            onChange={(e) =>
              updateShotTransition(current.shot_id, {
                kind: e.target.value as TransitionKind,
                duration_us: current.transition_out.duration_us || 500_000,
              })
            }
          >
            <option value="none">硬切</option>
            <option value="crossfade">叠化</option>
            <option value="fade_black">黑场淡入淡出</option>
          </select>
          <label className="flex items-center gap-1">
            时长
            <input
              aria-label="转场时长"
              type="number"
              min={0.1}
              max={Math.max(0.1, maxUs / 1e6)}
              step={0.1}
              disabled={current.transition_out.kind === "none" || maxUs < MIN_TRANSITION_US}
              className="w-16 bg-surface-800 rounded px-1"
              value={(current.transition_out.duration_us / 1e6).toFixed(1)}
              onChange={(e) =>
                updateShotTransition(current.shot_id, {
                  kind: current.transition_out.kind,
                  duration_us: Math.round(Number(e.target.value) * 1e6),
                })
              }
            />
            秒
          </label>
          <span className="text-slate-500">
            {transitionLabel(current.transition_out.kind)}
            {current.transition_out.kind === "crossfade" ? "会缩短成片时长" : ""}
          </span>
        </div>
      )}
    </div>
  );
}
