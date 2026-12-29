import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, LoaderCircle, X } from "lucide-react";
import { errorMessage } from "../lib/api";

export interface MediaPanelProps {
  close: () => void;
  back: () => void;
}

export const action =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-surface-800 px-3 py-2 text-xs text-slate-100 hover:bg-surface-700 disabled:opacity-40 disabled:cursor-not-allowed";
export const primary =
  "inline-flex items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed";
export const field =
  "rounded-md border border-surface-700 bg-surface-950 px-3 py-2 text-slate-100 outline-none focus:border-indigo-400";

export function MediaPanel({
  title,
  description,
  close,
  back,
  children,
  locked = false,
}: MediaPanelProps & {
  title: string;
  description: string;
  children: ReactNode;
  locked?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
      className="w-[950px] max-w-[96vw] max-h-[94vh] text-xs whitespace-normal bg-surface-900 text-slate-100 rounded-xl border border-surface-700 p-0 backdrop:bg-black/75"
    >
      <div className="flex flex-col max-h-[92vh]">
        <div className="flex gap-3 px-5 py-4 border-b items-start">
          <button
            disabled={locked}
            onClick={back}
            title="返回工程管理"
            className="p-1 rounded hover:bg-surface-700 disabled:opacity-30"
          >
            <ArrowLeft size={16} />
          </button>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-semibold">{title}</h2>
            <p className="mt-1 text-slate-400 leading-relaxed">{description}</p>
          </div>
          <button
            disabled={locked}
            onClick={close}
            title={"关闭" + title}
            className="p-1 rounded hover:bg-surface-700 disabled:opacity-30"
          >
            <X size={16} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

// Filesystem calls can outlive the view. Invalidate the operation token on
// cancel, replacement, unmount, or a late response to an earlier scan.
export function useMediaTask() {
  const pending = useRef<AbortController>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useEffect(
    () => () => {
      pending.current?.abort();
    },
    [],
  );
  const cancel = () => {
    pending.current?.abort();
    setBusy("");
  };
  const run = async (
    label: string,
    fn: (active: () => boolean, report: (s: string) => void, signal: AbortSignal) => Promise<void>,
  ) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const active = () => !controller.signal.aborted;
    setBusy(label);
    setError("");
    try {
      await fn(
        active,
        (s) => {
          if (active()) setBusy(s);
        },
        controller.signal,
      );
    } catch (err) {
      if (active()) setError(errorMessage(err));
    } finally {
      if (active()) setBusy("");
    }
  };
  const status = busy ? (
    <div role="status" className="flex gap-2 items-center bg-indigo-500/10 text-indigo-200 px-5 py-2">
      <LoaderCircle size={14} className="shrink-0 animate-spin" />
      <span className="flex-1 min-w-0 truncate" title={busy}>
        {busy}
      </span>
      <button className="hover:text-white" onClick={cancel}>
        取消操作
      </button>
    </div>
  ) : error ? (
    <p role="alert" className="px-5 py-2 bg-rose-500/10 text-rose-300 break-all">
      {error}
    </p>
  ) : null;
  return { run, busy, error, setError, cancel, status };
}
