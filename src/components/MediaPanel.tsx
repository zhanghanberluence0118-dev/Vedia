import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, LoaderCircle, X } from "lucide-react";
import { errorMessage } from "../lib/api";
import { Modal } from "./Modal";
import "../styles/media.css";

export interface MediaPanelProps {
  close: () => void;
  back: () => void;
}

export const action = "vd-button";
export const primary = "vd-button is-primary";
export const field = "media-field";

export function MediaPanel({
  title,
  description,
  close,
  back,
  children,
  locked = false,
  summary,
}: MediaPanelProps & {
  title: string;
  description?: string;
  children: ReactNode;
  summary?: ReactNode;
  locked?: boolean;
}) {
  return (
    <Modal label={title} close={locked ? undefined : close} className="media-window">
      <div className="media-shell">
        <header className="media-header">
          <button
            className="vd-icon"
            disabled={locked}
            onClick={back}
            aria-label="返回工程管理"
            title="返回工程管理"
          >
            <ChevronLeft size={17} />
          </button>
          <h2>{title}</h2>
          <div className="media-summary">{summary}</div>
          <button
            className="vd-icon"
            disabled={locked}
            onClick={close}
            aria-label={"关闭" + title}
            title={"关闭" + title}
          >
            <X size={16} />
          </button>
        </header>
        {description && <p className="media-description">{description}</p>}
        {children}
      </div>
    </Modal>
  );
}

// Filesystem calls can outlive the view. Invalidate the operation token on
// cancel, replacement, unmount, or a late response to an earlier scan.
export function useMediaTask() {
  const pending = useRef<AbortController>();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useLayoutEffect(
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
    <div role="status" className="media-status">
      <LoaderCircle size={14} className="shrink-0 animate-spin" />
      <span className="flex-1 min-w-0 truncate" title={busy}>
        {busy}
      </span>
      <button className="vd-button is-quiet" onClick={cancel}>
        取消操作
      </button>
    </div>
  ) : error ? (
    <p role="alert" className="media-status is-error">
      {error}
    </p>
  ) : null;
  return { run, busy, error, setError, cancel, status };
}
