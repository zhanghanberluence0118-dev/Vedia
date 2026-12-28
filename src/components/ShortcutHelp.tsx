import { useEffect, useRef } from "react";

const ROWS: [string, string][] = [
  ["空格", "播放或暂停"],
  ["J / K / L", "倒放穿梭、暂停、正放穿梭；再按可到 2×、4×"],
  ["← →", "上一镜或下一镜"],
  [", .", "后退或前进一帧，Shift 一次十帧"],
  ["Home / End", "到本集开头或结尾"],
  ["Q / W", "从当前帧开始、保留到当前帧结束"],
  ["1–9", "选用当前镜头的第 1–9 个画面版本"],
  ["[ ]", "切换上一个、下一个画面版本"],
  ["C", "对照当前版本与下一候选"],
  ["N", "在播放头添加审片批注"],
  ["= -", "放大或缩小时间线"],
  ["?", "打开或关闭本快捷键一览"],
  ["M / S", "时间线音轨按钮：静音或独奏，不是键盘快捷键"],
  ["Cmd/Ctrl + F", "查找镜头、台词、素材或备注"],
  ["Cmd/Ctrl + S", "保存工程"],
  ["Cmd/Ctrl + Shift + S", "另存为"],
  ["Cmd/Ctrl + Z / Shift + Z", "撤销或重做"],
];

export function ShortcutHelp({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="快捷键一览"
      className="w-[min(520px,92vw)] rounded-xl border border-surface-700 bg-surface-900 text-slate-100 p-5 backdrop:bg-black/70 text-xs"
    >
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-semibold">快捷键一览</h2>
        <button onClick={close}>关闭</button>
      </div>
      <dl className="space-y-1.5">
        {ROWS.map(([key, text]) => (
          <div key={key} className="flex gap-3">
            <dt className="w-40 shrink-0 font-mono text-indigo-300">{key}</dt>
            <dd className="text-slate-300">{text}</dd>
          </div>
        ))}
      </dl>
    </dialog>
  );
}
