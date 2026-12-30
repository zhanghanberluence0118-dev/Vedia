import { CheckCircle2, CircleAlert, Info, LoaderCircle, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";

const icons = { success: CheckCircle2, error: CircleAlert, info: Info };

export function Notices() {
  const busy = useStore((s) => s.busyLabel);
  const action = useStore((s) => s.busyAction);
  const cancel = action?.cancel;
  useEffect(() => {
    if (!cancel) return;
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      cancel?.();
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [cancel]);
  const toast = useStore((s) => s.toast);
  const clear = useStore((s) => s.clearToast);
  const stale = useStore((s) => {
    const owner = s.toast?.action?.project ?? s.toast?.undoProject;
    return !!owner && owner !== s.project;
  });
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!toast) {
      setHover(false);
      setFocused(false);
      return;
    }
    if (stale) {
      clear();
      return;
    }
    if (hover || focused || busy) return;
    const timer = window.setTimeout(
      clear,
      toast.action ? 18000 : toast.type === "error" || toast.undoProject ? 9000 : 4500,
    );
    return () => window.clearTimeout(timer);
  }, [toast, hover, focused, clear, stale, busy]);
  const Icon = toast ? icons[toast.type] : Info;
  return (
    <>
      {busy && (
        <div role="status" className="vd-busy vd-glass">
          <LoaderCircle className="animate-spin" size={16} aria-hidden="true" />
          <span>{busy}</span>
          {action?.percent !== undefined && (
            <span
              role="progressbar"
              aria-label={busy}
              aria-valuenow={action.percent}
              className="vd-busy-percent"
            >
              {action.percent}%
            </span>
          )}
          {cancel && (
            <button className="vd-notice-action" title="取消 (Esc)" onClick={cancel}>
              取消
            </button>
          )}
        </div>
      )}
      {toast && !stale && !busy && (
        <div
          role={toast.type === "error" ? "alert" : "status"}
          className={"vd-notice vd-glass is-" + toast.type}
          data-action={toast.action ? true : undefined}
          onPointerEnter={() => setHover(true)}
          onPointerLeave={() => setHover(false)}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
          }}
        >
          <Icon className="vd-notice-icon" size={17} aria-hidden="true" />
          <div>{toast.text}</div>
          {toast.action && (
            <button
              className="vd-notice-action"
              disabled={!!busy}
              onClick={() => {
                const state = useStore.getState();
                if (toast.action?.project === state.project && !state.busyLabel) {
                  clear();
                  toast.action.run();
                }
              }}
            >
              {toast.action.label}
            </button>
          )}
          {toast.undoProject && (
            <button
              className="vd-notice-action"
              disabled={!!busy}
              onClick={() => {
                const state = useStore.getState();
                if (toast.undoProject === state.project && !state.busyLabel) state.undo();
                clear();
              }}
            >
              <Undo2 size={14} aria-hidden="true" />
              撤销
            </button>
          )}
          <button aria-label="关闭通知" className="vd-icon" onClick={clear}>
            <X size={15} />
          </button>
        </div>
      )}
    </>
  );
}
