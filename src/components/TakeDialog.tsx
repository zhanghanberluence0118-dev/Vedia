import { Trash2 } from "lucide-react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Project, Shot, Take } from "../types/vedia";
import { Modal } from "./Modal";
import { SourceMonitor } from "./SourceMonitor";
import { TakeComparison } from "./TakeComparison";
import { TakeNote } from "./TakeNote";
import type { TakeSlot } from "./TakeShelf";

export type Session = {
  kind: "source" | "compare" | "note" | "remove";
  project: Project;
  shot: Shot;
  slot: TakeSlot;
  take: Take;
  asset?: Asset;
  current?: Take;
  offset: number;
};

export default function TakeDialog({
  session,
  close,
  onChoose,
}: {
  session: Session;
  close: () => void;
  onChoose?: () => void;
}) {
  const { kind, project, shot, slot, take, asset, current, offset } = session;
  const stale = useWorkbenchStore((s) => s.project !== project || s.selectedShotId !== shot.id);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const selected = take.id === current?.id;
  const takes = slot === "picture" ? shot.picture_takes : shot.voice_takes;
  function commit(change: () => void) {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel || state.project !== project || state.selectedShotId !== shot.id) return;
    change();
    close();
  }
  if (kind === "source" && asset)
    return (
      <SourceMonitor
        session={{ slot, project, shotId: shot.id, asset, take, active: selected }}
        close={close}
        onChoose={onChoose}
      />
    );
  if (kind === "note")
    return (
      <TakeNote
        take={take}
        file={asset?.file_name ?? ""}
        close={close}
        stale={stale}
        busy={busy}
        takes={takes}
        save={(note, label) =>
          commit(() => {
            const state = useWorkbenchStore.getState();
            state.updateTake(shot.id, slot, take.id, {
              ...(note === take.note ? {} : { note }),
              ...(label === take.label ? {} : { label }),
            });
            state.finishEditing();
          })
        }
      />
    );
  if (kind === "remove") {
    const next = takes.find((other) => other.id !== take.id);
    const slotName = slot === "picture" ? "画面" : "配音";
    return (
      <Modal label="移除版本" close={close} className="vd-confirm">
        <div className="vd-confirm-heading">
          <Trash2 size={18} />
          <h2>移除「{take.label}」？</h2>
        </div>
        <p>
          将从「{shot.title}」移除此{slotName}版本{take.note ? "及备注" : ""}，保留原始素材。
          {selected && (next ? `将改用「${next.label}」。` : `移除后此镜将没有${slotName}。`)}
        </p>
        {stale && <p role="alert">工程或镜头已变化，请重新选择版本。</p>}
        <div className="vd-modal-actions">
          <button className="vd-button" onClick={close}>
            取消
          </button>
          <button
            className="vd-button is-danger"
            disabled={busy || stale}
            onClick={() =>
              commit(() => {
                useWorkbenchStore.getState().deleteTake(shot.id, slot, take.id);
              })
            }
          >
            确认移除
          </button>
        </div>
      </Modal>
    );
  }
  if (kind !== "compare" || !current || !asset) return null;
  const byId = new Map(project.assets.map((a) => [a.id, a]));
  const currentAsset = byId.get(current.asset_id);
  if (!currentAsset) return null;
  const choices = takes.flatMap((t) => {
    const file = byId.get(t.asset_id);
    return file && t.id !== current.id ? [{ take: t, asset: file }] : [];
  });
  return (
    <TakeComparison
      current={{ take: current, asset: currentAsset }}
      candidate={{ take, asset }}
      fps={project.settings.fps}
      initialOffset={offset}
      choices={choices}
      busy={busy}
      stale={stale}
      close={close}
      choose={(id) =>
        commit(() => {
          useWorkbenchStore.getState().activateTake(shot.id, "picture", id);
          onChoose?.();
        })
      }
    />
  );
}
