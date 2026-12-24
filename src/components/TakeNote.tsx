import { useEffect, useRef, useState } from "react";
import { MessageSquareText } from "lucide-react";
import type { Take } from "../types/vedia";

export function TakeNote({
  take,
  file,
  save,
}: {
  take: Take;
  file: string;
  save: (note: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  return (
    <>
      <button
        title={take.note || "添加选片备注"}
        aria-label={`编辑 ${take.label} 备注`}
        className={`p-0.5 rounded hover:bg-surface-700 ${take.note ? "text-sky-300" : "text-slate-400"}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <MessageSquareText size={13} />
      </button>
      {open && (
        <dialog
          onClose={() => setOpen(false)}
          ref={dialog}
          aria-label="选片备注"
          onClick={(e) => e.stopPropagation()}
          className="w-96 rounded-xl bg-surface-900 border border-surface-700 text-slate-100 p-5 backdrop:bg-black/70"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const note = String(new FormData(e.currentTarget).get("note") || "").trim();
              dialog.current?.close();
              if (note !== take.note) save(note);
            }}
          >
            <h3 className="text-sm font-semibold">{take.label} · 选片备注</h3>
            <p className="text-xs text-slate-400 truncate mt-1 mb-3" title={file}>
              {file}
            </p>
            <textarea
              name="note"
              aria-label="版本备注"
              rows={5}
              maxLength={1000}
              defaultValue={take.note}
              placeholder="记录表演、口型、接戏或需要重做的细节…"
              className="w-full p-3 rounded-lg text-sm bg-surface-950 border border-surface-700 focus:border-indigo-400 outline-none"
            />
            <div className="flex justify-end gap-4 text-xs mt-3">
              <button type="button" onClick={() => dialog.current?.close()}>
                取消
              </button>
              <button className="px-3 py-2 rounded bg-indigo-600" type="submit">
                保存备注
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
