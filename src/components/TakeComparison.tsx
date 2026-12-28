import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { formatTimecode, frameUs } from "../lib/time";
import type { Asset, Take } from "../types/vedia";

type Source = { asset: Asset; take: Take };

function Frame({ source, offset }: { source: Source; offset: number }) {
  const video = useRef<HTMLVideoElement>(null);
  const url = toPlayableUrl(source.asset.source_path) ?? undefined;
  const seek = () => {
    if (video.current?.readyState) video.current.currentTime = (source.take.trim_in_us + offset) / 1e6;
  };
  useEffect(seek, [source.take.trim_in_us, offset, url]);
  const style = "w-full h-full object-contain bg-black";
  return source.asset.kind === "image" ? (
    <img className={style} src={url} alt={source.take.label} />
  ) : (
    <video
      className={style}
      ref={video}
      src={url}
      muted
      playsInline
      preload="auto"
      onLoadedMetadata={seek}
    />
  );
}

interface Props {
  current: Source;
  candidate: Source;
  fps: string;
  initialOffset: number;
  close: () => void;
  choose: () => void;
}

export function TakeComparison({ current, candidate, fps, initialOffset, close, choose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const step = frameUs(fps);
  const duration = Math.min(
    ...[current, candidate].map(({ take }) => take.trim_out_us - take.trim_in_us),
  );
  const last = Math.max(0, Math.ceil(duration / step) - 1);
  const [frame, setFrame] = useState(() =>
    Math.min(last, Math.max(0, Math.round(initialOffset / step))),
  );
  const [split, setSplit] = useState(50);
  const time = Math.round(frame * step);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        choose();
        return;
      }
      if (e.code === "Comma") {
        e.preventDefault();
        setFrame((f) => Math.max(0, f - (e.shiftKey ? 10 : 1)));
      }
      if (e.code === "Period") {
        e.preventDefault();
        setFrame((f) => Math.min(last, f + (e.shiftKey ? 10 : 1)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choose, last]);

  return (
    <dialog
      ref={dialog}
      onCancel={close}
      aria-label="版本对照"
      className="w-[min(900px,90vw)] rounded-xl border border-surface-700 bg-surface-900 text-slate-200 shadow-2xl backdrop:bg-black/80"
    >
      <div className="flex items-center justify-between px-5 py-3">
        <strong className="text-sm">版本对照</strong>
        <span className="text-xs text-slate-400">按各自入点对齐 · 仅比较共同长度</span>
        <button title="关闭对照" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="relative h-[58vh] select-none">
        <Frame source={current} offset={time} />
        <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
          <Frame source={candidate} offset={time} />
        </div>
        <div className="absolute top-3 left-3 rounded bg-black/70 px-2 py-1 text-xs">
          当前 · {current.take.label}
        </div>
        <div className="absolute top-3 right-3 rounded bg-indigo-600 px-2 py-1 text-xs">
          候选 · {candidate.take.label}
        </div>
        <div className="absolute inset-y-0 w-px bg-white shadow" style={{ left: split + "%" }}>
          <span className="absolute top-1/2 -translate-x-1/2 rounded-full bg-white text-slate-900 px-1.5">
            ↔
          </span>
        </div>
        <input
          type="range"
          aria-label="分屏位置"
          className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
          min={0}
          max={100}
          value={split}
          onChange={(e) => setSplit(+e.target.value)}
        />
      </div>
      <div className="flex items-center gap-4 p-4 text-xs">
        <span className="font-mono">{formatTimecode(time)}</span>
        <input
          type="range"
          aria-label="对照帧"
          className="flex-1 accent-indigo-400"
          min={0}
          max={last}
          value={frame}
          onChange={(e) => setFrame(+e.target.value)}
        />
        <button onClick={close}>保留 {current.take.label}</button>
        <button onClick={choose} className="rounded bg-indigo-600 hover:bg-indigo-500 px-4 py-2">
          选用 {candidate.take.label}
        </button>
      </div>
    </dialog>
  );
}
