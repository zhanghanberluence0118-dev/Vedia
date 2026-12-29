import { useId, useState } from "react";
import { Trash2 } from "lucide-react";
import { useShotDeletion } from "../lib/commands";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import { hasBlockingModal, Modal } from "./Modal";

function describeDeletion(project: Project, ids: string[]) {
  const ep = project.episodes.find((ep) => ep.id === project.active_episode_id) ?? project.episodes[0];
  const selected = new Set(ids);
  const shots = ep?.scenes.flatMap((sc) => sc.shots.filter((s) => selected.has(s.id))) ?? [];
  if (!ids.length || shots.length !== ids.length) return null;
  const versions = shots.reduce((n, s) => n + s.picture_takes.length + s.voice_takes.length, 0);
  const reviews = shots.reduce((n, s) => n + (s.review_marks?.length ?? 0), 0);
  const subject =
    shots.length === 1 ? "「" + (shots[0].title || "未命名镜头") + "」" : shots.length + " 个镜头";
  const affected = [versions && versions + " 个画面或配音版本", reviews && reviews + " 条审片批注"]
    .filter(Boolean)
    .join("和");
  return { project, ids, subject, affected };
}

type Pending = NonNullable<ReturnType<typeof describeDeletion>>;

function apply(plan: Pending) {
  const state = useWorkbenchStore.getState();
  if (state.busyLabel || state.project !== plan.project) {
    state.showToast("info", "工程已变化，请重新选择要删除的镜头。");
    return;
  }
  state.deleteShots(plan.ids);
  const current = useWorkbenchStore.getState().project;
  if (current !== state.project) {
    useWorkbenchStore.setState({
      toast: { type: "info", text: "已删除" + plan.subject, undoProject: current },
    });
  }
}

export function ShotDeletion() {
  const [plan, setPlan] = useState<Pending | null>(null);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const description = useId();
  useShotDeletion((ids) => {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel || hasBlockingModal() || plan) return;
    const pending = describeDeletion(state.project, ids);
    if (!pending) return;
    state.setIsPlaying(false);
    if (ids.length === 1 && !pending.affected) apply(pending);
    else setPlan(pending);
  });
  if (!plan) return null;
  return (
    <Modal
      className="vd-confirm"
      label="删除镜头"
      describedBy={description}
      close={() => setPlan(null)}
    >
      <div className="vd-confirm-heading">
        <Trash2 size={18} aria-hidden="true" />
        <h2>删除{plan.subject}？</h2>
      </div>
      <p id={description}>
        {plan.affected && plan.affected + "会随镜头一起移除。"}
        原始素材会保留，删除后可撤销。
      </p>
      <div className="vd-modal-actions">
        <button className="vd-button" onClick={() => setPlan(null)}>
          取消
        </button>
        <button
          className="vd-button is-danger"
          disabled={busy}
          onClick={() => {
            apply(plan);
            setPlan(null);
          }}
        >
          确认删除
        </button>
      </div>
    </Modal>
  );
}
