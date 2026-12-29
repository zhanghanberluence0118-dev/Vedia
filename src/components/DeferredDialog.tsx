import { Component, lazy, Suspense, useReducer, type ComponentType, type ReactNode } from "react";
import { Modal } from "./Modal";

type Loader<P extends object> = () => Promise<{ default: ComponentType<P> }>;
type BoundaryProps = { children: ReactNode; close: () => void; retry: () => void };
class DialogBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    const { close, retry } = this.props;
    return (
      <Modal label="打开失败" className="vd-confirm" close={close}>
        <h2>无法打开此窗口</h2>
        <p role="alert">请重试。若仍无法打开，请先保存工程，再重新启动工作台。</p>
        <div className="vd-modal-actions">
          <button className="vd-button" onClick={close}>
            关闭
          </button>
          <button className="vd-button is-primary" onClick={retry}>
            重试
          </button>
        </div>
      </Modal>
    );
  }
}

// A stable loader (declared at module scope) identifies a dialog chunk.
// Reusing the lazy view avoids suspending again and dropping the first
// keyboard action on subsequent opens. A failed import is never pinned.
const views = new WeakMap<object, unknown>();
function viewFor<P extends object>(load: Loader<P>) {
  if (!views.has(load))
    views.set(
      load,
      lazy(async () => {
        try {
          return await load();
        } catch (error) {
          views.delete(load);
          throw error;
        }
      }),
    );
  return views.get(load) as ComponentType<P>;
}

export function DeferredDialog<P extends object>({
  load,
  props,
  close,
}: {
  load: Loader<P>;
  props: P;
  close: () => void;
}) {
  const [attempt, again] = useReducer((n: number) => n + 1, 0);
  const View = viewFor(load);
  const retry = () => {
    views.delete(load);
    again();
  };
  return (
    <DialogBoundary key={attempt} close={close} retry={retry}>
      <Suspense
        fallback={
          <Modal label="正在打开" className="vd-confirm" close={close}>
            <p role="status">正在打开…</p>
            <div className="vd-modal-actions">
              <button className="vd-button" onClick={close}>
                取消
              </button>
            </div>
          </Modal>
        }
      >
        <View {...props} />
      </Suspense>
    </DialogBoundary>
  );
}
