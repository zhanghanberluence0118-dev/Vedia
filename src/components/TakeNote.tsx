import { useLayoutEffect, useRef, useState } from "react";
import type { Take } from "../types/vedia";
import { Modal } from "./Modal";

export function TakeNote({
  take,
  file,
  takes,
  stale,
  busy,
  save,
  close,
}: {
  take: Take;
  file: string;
  takes: Take[];
  stale: boolean;
  busy: boolean;
  save: (note: string, label: string) => void;
  close: () => void;
}) {
  const [text, setText] = useState(take.note);
  const [name, setName] = useState(take.label);
  const field = useRef<HTMLTextAreaElement>(null);
  const label = name === take.label ? name : name.trim();
  const duplicate = label !== take.label && takes.some((t) => t.id !== take.id && t.label === label);
  const problem = stale
    ? "工程或镜头已变化，请重新打开。"
    : duplicate
      ? "已有同名版本。"
      : !label
        ? "请填写版本名。"
        : "";
  useLayoutEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <Modal label="选片备注" close={close} className="lib-dialog take-note-dialog">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (problem || busy) return;
          const note = text === take.note ? text : text.trim();
          if (note === take.note && label === take.label) close();
          else save(note, label);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          if (!e.repeat) e.currentTarget.requestSubmit();
        }}
      >
        <h2>选片备注</h2>
        <p className="truncate" title={file}>
          {file}
        </p>
        <label>
          版本名
          <input type="text" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <span className="flex justify-between">
            备注<span>{text.length} / 1000</span>
          </span>
          <textarea
            ref={field}
            aria-label="版本备注"
            rows={5}
            maxLength={1000}
            value={text}
            placeholder="记录表演、口型或接戏的细节…"
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {problem && <p role="alert">{problem}</p>}
        <div className="vd-modal-actions">
          <button className="vd-button" type="button" onClick={close}>
            取消
          </button>
          <button
            className="vd-button is-primary"
            title="Cmd / Ctrl + Enter"
            type="submit"
            disabled={busy || !!problem}
          >
            保存备注
          </button>
        </div>
      </form>
    </Modal>
  );
}
