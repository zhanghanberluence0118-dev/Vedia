import { shortcutText } from "../lib/keys";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReviewItem } from "../lib/director";
import { composingText } from "../lib/documentInput";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import type { ReviewControls } from "./DirectorReview";
import { Modal } from "./Modal";
import { ShotStill } from "./ShotReel";

const categories = ["接戏", "人物", "口型", "穿帮", "声音", "其他"];

export function ReviewEditor({ review, item }: { review: ReviewControls; item: ReviewItem }) {
  const { shot, mark } = item;
  const project = store((s) => s.project);
  const original = useRef(project);
  const changed = original.current !== project;
  const busy = store((s) => !!s.busyLabel);
  const [text, setText] = useState(mark.text);
  const [category, setCategory] = useState(mark.category);
  const [redo, setRedo] = useState(mark.redo);
  const field = useRef<HTMLTextAreaElement>(null);
  const existing = shot.review_marks.some((m) => m.id === mark.id);
  const ready = !!text.trim() && !busy && !changed;
  const close = () => review.setEditing(null);
  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);
  return (
    <Modal label="审片批注" close={close} className="note-sheet">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready || composingText() || store.getState().project !== original.current) return;
          const updated = { ...mark, text: text.trim(), category, redo };
          store.getState().putReview(shot.shot_id, updated);
          review.jump({ ...item, mark: updated }, true);
          close();
        }}
        onKeyDown={(e) => {
          if (
            e.key !== "Enter" ||
            !(e.metaKey || e.ctrlKey) ||
            e.repeat ||
            e.nativeEvent.isComposing ||
            composingText()
          )
            return;
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }}
      >
        <div className="note-shot">
          <div className="note-still">
            <ShotStill shot={shot} />
          </div>
          <div>
            <h2>{existing ? "编辑批注" : "添加审片批注"}</h2>
            <p title={shot.title}>
              第 {shot.scene_number} 场 · {shot.title} · {shot.picture_take?.label ?? "暂无画面"}
            </p>
          </div>
          <time>{formatTimecode(item.time)}</time>
        </div>
        <div className="note-categories" role="group" aria-label="问题类型">
          {categories.map((c) => (
            <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)}>
              {c}
            </button>
          ))}
        </div>
        <textarea
          ref={field}
          rows={4}
          aria-label="问题描述"
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          maxLength={1000}
          placeholder="写下这个画面需要调整的地方…"
        />
        <div className="note-options">
          <label>
            <input type="checkbox" checked={redo} onChange={(e) => setRedo(e.currentTarget.checked)} />
            加入补镜清单
          </label>
          {text.length > 850 && <span>{text.length} / 1000</span>}
        </div>
        {changed ? (
          <p className="note-warning" role="alert">
            工程已经变化，请复制批注后重新定位。
          </p>
        ) : (
          item.reason && (
            <p className="note-warning" role="status">
              待复核 · {item.reason}，保存文字会保留原位置。
            </p>
          )
        )}
        <div className="vd-modal-actions">
          <span>{shortcutText("⌘Enter")} 保存</span>
          <button type="button" className="vd-button is-quiet" onClick={close}>
            取消
          </button>
          <button
            className="vd-button is-primary"
            disabled={!ready}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            保存批注
          </button>
        </div>
      </form>
    </Modal>
  );
}
