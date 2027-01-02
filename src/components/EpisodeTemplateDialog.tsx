import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { aspects, rates } from "../lib/formats";
import {
  draftFromProject,
  readTemplates,
  removeTemplate,
  saveTemplate,
  templateFromDraft,
  type EpisodeTemplate,
  type TemplateDraft,
} from "../lib/episodeTemplate";
import { projectRate } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { Modal } from "./Modal";
import "../styles/production.css";

export default function EpisodeTemplateDialog({ close }: { close: () => void }) {
  const project = useWorkbenchStore((s) => s.project);
  const [templates, setTemplates] = useState(() => readTemplates());
  const [draft, setDraft] = useState<TemplateDraft>(() => draftFromProject(project, project.name));
  const [error, setError] = useState("");
  const currentFps = projectRate(draft.fps);
  const selected = useMemo(
    () => templates.find((item) => item.name === draft.name.trim()) ?? templates[0],
    [templates, draft.name],
  );

  function patch(next: Partial<TemplateDraft>) {
    setDraft((current) => ({ ...current, ...next }));
  }

  function persist() {
    try {
      const template = templateFromDraft(project, draft);
      setTemplates(saveTemplate(template));
      setError("");
      useWorkbenchStore.getState().showToast("success", "已保存剧集模板「" + template.name + "」");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function apply(template: EpisodeTemplate, create: boolean) {
    useWorkbenchStore.getState().applyEpisodeTemplate(template, create);
    useWorkbenchStore
      .getState()
      .showToast("success", (create ? "已新建分集并应用模板「" : "已将模板「") + template.name + "」应用到当前集");
    close();
  }

  return (
    <Modal label="剧集模板" close={close} className="production-sheet">
      <header className="production-head">
        <div>
          <h2>剧集模板</h2>
          <p>把当前画幅、帧率、字幕偏好和默认导出配置存到本机，再应用到新建集或已有集。</p>
        </div>
        <button className="vd-icon" aria-label="关闭剧集模板" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="production-grid">
        <label>
          模板名称
          <input
            value={draft.name}
            maxLength={40}
            onChange={(e) => patch({ name: e.target.value })}
            aria-label="模板名称"
          />
        </label>
        <label>
          画幅
          <select value={draft.aspect} onChange={(e) => patch({ aspect: e.target.value })} aria-label="模板画幅">
            {aspects.map(([aspect, name]) => (
              <option key={aspect} value={aspect}>
                {name} {aspect}
              </option>
            ))}
          </select>
        </label>
        <label>
          帧率
          <select value={currentFps} onChange={(e) => patch({ fps: e.target.value })} aria-label="模板帧率">
            {rates.map(([value, label]) => (
              <option key={value} value={value}>
                {label} fps
              </option>
            ))}
          </select>
        </label>
        <label>
          字幕位置
          <select
            value={draft.subtitle_position}
            onChange={(e) => patch({ subtitle_position: e.target.value === "top" ? "top" : "bottom" })}
            aria-label="字幕位置"
          >
            <option value="bottom">底部</option>
            <option value="top">顶部</option>
          </select>
        </label>
        <label>
          单行字数
          <input
            type="number"
            min={8}
            max={32}
            value={draft.subtitle_max_chars}
            onChange={(e) => patch({ subtitle_max_chars: Number(e.target.value) })}
            aria-label="字幕单行字数"
          />
        </label>
        <label>
          最多行数
          <input
            type="number"
            min={1}
            max={4}
            value={draft.subtitle_max_lines}
            onChange={(e) => patch({ subtitle_max_lines: Number(e.target.value) })}
            aria-label="字幕最多行数"
          />
        </label>
        <label>
          默认导出字幕
          <select
            value={draft.export_captions}
            onChange={(e) =>
              patch({
                export_captions:
                  e.target.value === "all" || e.target.value === "none" ? e.target.value : "enabled",
              })
            }
            aria-label="默认导出字幕"
          >
            <option value="enabled">仅已开启字幕</option>
            <option value="all">全部台词</option>
            <option value="none">不附字幕</option>
          </select>
        </label>
        <label className="production-check">
          <input
            type="checkbox"
            checked={draft.subtitle_default}
            onChange={(e) => patch({ subtitle_default: e.target.checked })}
          />
          新建空白镜头默认开启字幕
        </label>
      </div>
      {error && (
        <p className="production-error" role="alert">
          {error}
        </p>
      )}
      <div className="production-actions">
        <button className="vd-button is-primary" onClick={persist}>
          保存为本地模板
        </button>
      </div>
      <section className="production-saved">
        <h3>已保存模板</h3>
        {!templates.length ? (
          <p className="production-empty">还没有本地模板。模板只保存在这台设备，可随时删除。</p>
        ) : (
          <ul>
            {templates.map((template) => (
              <li key={template.id}>
                <div>
                  <strong>{template.name}</strong>
                  <p>
                    {template.settings.aspect} · {projectRate(template.settings.fps)} fps · 字幕
                    {template.production.subtitle_position === "top" ? "顶部" : "底部"}
                  </p>
                </div>
                <button className="vd-button" onClick={() => apply(template, false)}>
                  应用到当前集
                </button>
                <button className="vd-button" onClick={() => apply(template, true)}>
                  新建集并应用
                </button>
                <button
                  className="vd-button is-quiet"
                  onClick={() => setTemplates(removeTemplate(template.id))}
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && <p className="production-note">应用后可用撤销恢复画幅、帧率和字幕偏好。</p>}
      </section>
    </Modal>
  );
}
