import { Columns2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toPlayableUrl } from "../lib/api";
import { formatTimecode } from "../lib/time";
import { trimPlan, type TrimRequest } from "../lib/trim";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
function Boundary({
  path,
  time,
  label,
  title,
}: {
  path: string;
  time: number;
  label: string;
  title: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const video = ref.current!;
    const update = () => {
      video.currentTime = Math.max(0, time) / 1e6;
    };
    if (video.readyState >= 1) update();
    else video.addEventListener("loadedmetadata", update, { once: true });
    return () => video.removeEventListener("loadedmetadata", update);
  }, [time]);
  return (
    <figure className="min-w-0">
      <figcaption className="mb-2 flex items-center gap-2">
        <span className="text-indigo-300 shrink-0">{label}</span>
        <span className="truncate text-slate-300" title={title}>
          {title}
        </span>
        <span className="ml-auto font-mono text-slate-400">{formatTimecode(time)}</span>
      </figcaption>
      <div className="relative bg-black rounded overflow-hidden">
        <video
          className="w-full h-[min(36vh,310px)] object-contain"
          ref={ref}
          src={toPlayableUrl(path) ?? undefined}
          onError={() => setFailed(true)}
          muted
          playsInline
          preload="auto"
        />
        {failed && (
          <p className="absolute inset-0 grid place-items-center text-amber-300">
            无法预览，请检查原片
          </p>
        )}
      </div>
    </figure>
  );
}
function Editor({ initial, close }: { initial: TrimRequest; close: () => void }) {
  const [request, setRequest] = useState(initial);
  const ref = useRef<HTMLDialogElement>(null);
  const shots = useMemo(() => assembleEpisode(initial.project), [initial.project]);
  const plan = trimPlan(shots, request);
  const stale = useWorkbenchStore((s) => s.project !== initial.project || !!s.busyLabel);
  const applicable = !stale && !("error" in plan) && !!request.frames;
  const apply = () => {
    if (!applicable) return;
    useWorkbenchStore.getState().applyTrim(request);
    close();
  };
  const move = (d: number) => {
    if ("error" in plan) return;
    setRequest((s) => ({ ...s, frames: Math.max(plan.min, Math.min(plan.max, s.frames + d)) }));
  };
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="双画面精修"
      onCancel={close}
      className="m-auto w-[min(92vw,880px)] max-h-[92vh] overflow-auto rounded-xl bg-surface-900 border border-surface-700 text-slate-200 text-xs p-5 shadow-2xl backdrop:bg-black/65"
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
        if (["ArrowLeft", "ArrowRight", "Comma", "Period"].includes(e.code)) {
          e.preventDefault();
          move((e.shiftKey ? 10 : 1) * (["ArrowLeft", "Comma"].includes(e.code) ? -1 : 1));
        }
      }}
    >
      <header className="flex gap-3 items-center mb-5">
        <h2 className="text-sm font-semibold mr-2">双画面精修</h2>
        {(["roll", "slip"] as const).map((mode) => (
          <button
            key={mode}
            aria-pressed={request.mode === mode}
            onClick={() => setRequest({ ...request, mode, frames: 0 })}
            className="px-3 py-1.5 rounded bg-surface-800 hover:text-white aria-pressed:bg-indigo-500/20 aria-pressed:text-indigo-200"
          >
            {mode === "roll" ? "滚动修剪" : "滑移画面"}
          </button>
        ))}
        <button className="ml-auto p-1 hover:text-white" aria-label="关闭精修" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {"error" in plan ? (
        <p className="text-center p-8 text-slate-400">{plan.error}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Boundary
              key={"a" + plan.a.asset.id}
              path={plan.a.asset.source_path}
              title={plan.a.shot.title}
              label={plan.roll ? "前镜末帧" : "首帧"}
              time={plan.left}
            />
            <Boundary
              key={"b" + plan.b.asset.id}
              path={plan.b.asset.source_path}
              title={plan.b.shot.title}
              label={plan.roll ? "后镜首帧" : "末帧"}
              time={plan.right}
            />
          </div>
          <div className="flex items-center gap-4 mt-5 tabular-nums">
            <span>{plan.min} 帧</span>
            <input
              className="flex-1 accent-indigo-400 cursor-ew-resize"
              aria-label="精修帧偏移"
              type="range"
              min={plan.min}
              max={plan.max}
              disabled={plan.max === plan.min}
              value={request.frames}
              onChange={(e) => setRequest({ ...request, frames: e.target.valueAsNumber })}
            />
            <span>+{plan.max} 帧</span>
          </div>
          <div className="flex justify-center items-center gap-2 mt-3">
            {[-10, -1, 0, 1, 10].map((n) => (
              <button
                key={n}
                disabled={
                  n === 0
                    ? !request.frames
                    : n < 0
                      ? request.frames <= plan.min
                      : request.frames >= plan.max
                }
                className="px-3 py-1.5 rounded bg-surface-800 hover:bg-surface-700 disabled:opacity-40"
                onClick={() => (n ? move(n) : setRequest({ ...request, frames: 0 }))}
              >
                {n === 0 ? "复位" : (n > 0 ? "+" : "") + n + " 帧"}
              </button>
            ))}
            <output className="ml-2 font-mono text-indigo-200 min-w-16">
              {request.frames > 0 ? "+" : ""}
              {request.frames} 帧
            </output>
          </div>
          <p className="mt-4 text-slate-400 leading-relaxed">
            {plan.roll
              ? "切点 " + formatTimecode(plan.at) + " · 前后镜头一长一短，后镜配音和字幕从新切点开始。"
              : "调整当前镜头的原片区间，配音与字幕位置保持不变。"}
            原声随画面移动，本集总时长不变。
          </p>
          {plan.min === plan.max && (
            <p className="mt-2 text-amber-300">没有可用余量。请先在源监视器裁掉部分片头或片尾。</p>
          )}
        </>
      )}
      <footer className="flex items-center gap-3 mt-5 border-t border-surface-700 pt-4">
        <span className="mr-auto text-slate-400">
          {stale ? "工程状态已变化，请关闭后重试。" : "← → 逐帧　Shift 加速　Esc 取消"}
        </span>
        <button className="px-3 py-2 hover:text-white" onClick={close}>
          取消
        </button>
        <button
          className="rounded px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40"
          disabled={!applicable}
          onClick={apply}
        >
          应用精修
        </button>
      </footer>
    </dialog>
  );
}
export function TrimEditor() {
  const [initial, setInitial] = useState<TrimRequest | null>(null);
  const open = useCallback(() => {
    const { project, playheadUs: time, busyLabel, setIsPlaying } = useWorkbenchStore.getState();
    if (busyLabel || document.querySelector('dialog[open],[role="dialog"]')) return;
    setIsPlaying(false);
    const request: TrimRequest = { project, time, frames: 0, mode: "roll" };
    const shots = assembleEpisode(project);
    const roll = trimPlan(shots, request);
    const slip = trimPlan(shots, { ...request, mode: "slip" });
    if (("error" in roll || roll.min === roll.max) && !("error" in slip) && slip.min !== slip.max)
      request.mode = "slip";
    setInitial(request);
  }, []);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.code !== "KeyT" ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing
      )
        return;
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.closest('input,select,textarea,[role="textbox"]'))
      )
        return;
      e.preventDefault();
      open();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  return (
    <>
      <button
        className="flex items-center gap-1 px-2 py-1 rounded hover:bg-surface-800 text-slate-300"
        onClick={open}
        aria-label="双画面精修"
        aria-keyshortcuts="T"
        title="滚动修剪 / 滑移画面 (T)"
      >
        <Columns2 size={14} />
        <span className="hidden 2xl:inline">精修</span>
      </button>
      {initial && <Editor initial={initial} close={() => setInitial(null)} />}
    </>
  );
}
