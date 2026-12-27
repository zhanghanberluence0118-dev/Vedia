import { useEffect, useRef, useState } from "react";
import { Scissors } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { envelope, ramps } from "../lib/audio";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, AssembledShot, BgmClip } from "../types/vedia";

const seconds = (us: number) => String(Math.round(us / 1000) / 1000);
const micros = (s: string) => (s.trim() ? Math.round(Number(s) * 1e6) : NaN);

interface Props {
  clip: BgmClip;
  asset: Asset;
  shots: AssembledShot[];
  total: number;
}

export function MusicTiming({ clip, asset, shots, total }: Props) {
  const [open, setOpen] = useState(false);
  const element = useRef<HTMLDialogElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const [start, setStart] = useState("");
  const [head, setHead] = useState("");
  const [tail, setTail] = useState("");
  const [fadeIn, setFadeIn] = useState("0");
  const [fadeOut, setFadeOut] = useState("0");
  const [error, setError] = useState("");
  const fade_in_us = micros(fadeIn);
  const fade_out_us = micros(fadeOut);
  const at = micros(start),
    a = micros(head),
    b = micros(tail);
  const validTime = at >= 0 && at < total && a >= 0 && a < b && b <= asset.duration_us;
  const valid = validTime && [fade_in_us, fade_out_us].every((t) => Number.isSafeInteger(t) && t >= 0);
  const end = Math.min(total, at + b - a);
  const sourceEnd = String(asset.duration_us / 1e6);
  const duration = end - at;
  const { head: rampIn, tail: rampOut } = ramps({ fade_in_us, fade_out_us }, duration);
  const volumeAt = (elapsed: number) =>
    Math.min(1, clip.volume) * envelope({ fade_in_us, fade_out_us }, duration, elapsed);
  useEffect(() => {
    const el = player.current;
    if (!open || !el || !valid) return;
    let raf = 0;
    const tick = () => {
      const elapsed = el.currentTime * 1e6 - a;
      if (elapsed >= duration) el.pause();
      el.volume = volumeAt(elapsed);
      if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const startFrame = () => {
      cancelAnimationFrame(raf);
      tick();
    };
    el.addEventListener("playing", startFrame);
    return () => {
      el.removeEventListener("playing", startFrame);
      cancelAnimationFrame(raf);
      el.pause();
    };
  }, [open, valid, a, duration, clip.volume, fade_in_us, fade_out_us]);
  useEffect(() => {
    if (open) element.current?.showModal();
  }, [open]);
  useEffect(() => {
    player.current?.pause();
    setError("");
  }, [head, tail, start, fadeIn, fadeOut]);
  const openEditor = () => {
    useWorkbenchStore.getState().setIsPlaying(false);
    setStart(String(clip.timeline_start_us / 1e6));
    setHead(String(clip.trim_in_us / 1e6));
    setTail(String(clip.trim_out_us / 1e6));
    setFadeIn(String((clip.fade_in_us ?? 0) / 1e6));
    setFadeOut(String((clip.fade_out_us ?? 0) / 1e6));
    setError("");
    setOpen(true);
  };
  const inputClass =
    "px-2 py-1.5 rounded bg-surface-950 border border-surface-700 w-full mt-1 text-slate-100 font-mono";
  return (
    <>
      <button
        title="配乐定位与裁剪"
        onClick={openEditor}
        className="flex items-center gap-1 bg-amber-950/75 rounded px-2 py-1 hover:bg-amber-800"
      >
        <Scissors size={12} />
        定位与裁剪
      </button>
      {open && (
        <dialog
          ref={element}
          onClose={() => setOpen(false)}
          aria-label="配乐定位与裁剪"
          className="bg-surface-900 text-slate-200 w-[490px] p-5 rounded-xl backdrop:bg-black/70 border border-surface-700"
        >
          <h3 className="font-semibold text-sm">配乐定位与裁剪</h3>
          <p className="truncate mt-2 text-amber-300">
            {clip.label} · {formatTimecode(asset.duration_us)}
          </p>
          <form
            className="mt-5 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              if (
                at !== clip.timeline_start_us ||
                a !== clip.trim_in_us ||
                b !== clip.trim_out_us ||
                fade_in_us !== (clip.fade_in_us ?? 0) ||
                fade_out_us !== (clip.fade_out_us ?? 0)
              ) {
                useWorkbenchStore
                  .getState()
                  .updateBgm(clip.id, {
                    timeline_start_us: at,
                    trim_in_us: a,
                    trim_out_us: b,
                    fade_in_us,
                    fade_out_us,
                  });
              }
              element.current?.close();
            }}
          >
            <div className="grid grid-cols-3 gap-2 items-end">
              <label>
                本集起点（秒）
                <input
                  aria-label="本集起点"
                  className={inputClass}
                  type="number"
                  min="0"
                  step="any"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="py-2 rounded bg-surface-800 hover:bg-surface-700"
                onClick={() => setStart(seconds(useWorkbenchStore.getState().playheadUs))}
              >
                对齐播放头
              </button>
              <select
                aria-label="对齐镜头"
                className="p-2 rounded bg-surface-800 min-w-0"
                value=""
                onChange={(e) => setStart(e.target.value)}
              >
                <option value="" disabled>
                  对齐镜头…
                </option>
                {shots.map((s) => (
                  <option value={s.timeline_start_us / 1e6} key={s.shot_id}>
                    {s.scene_number} · {s.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2 items-end">
              <label>
                素材入点（秒）
                <input
                  aria-label="素材入点"
                  className={inputClass}
                  type="number"
                  min="0"
                  max={sourceEnd}
                  step="any"
                  value={head}
                  onChange={(e) => setHead(e.target.value)}
                />
              </label>
              <label>
                素材出点（秒）
                <input
                  aria-label="素材出点"
                  className={inputClass}
                  type="number"
                  min="0"
                  max={sourceEnd}
                  step="any"
                  value={tail}
                  onChange={(e) => setTail(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="py-2 rounded bg-surface-800 hover:bg-surface-700"
                onClick={() => {
                  setHead("0");
                  setTail(sourceEnd);
                }}
              >
                还原全曲
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2 items-end">
              <label>
                淡入（秒）
                <input
                  aria-label="淡入时长"
                  type="number"
                  min="0"
                  step="any"
                  className={inputClass}
                  value={fadeIn}
                  onChange={(e) => setFadeIn(e.target.value)}
                />
              </label>
              <label>
                淡出（秒）
                <input
                  aria-label="淡出时长"
                  type="number"
                  min="0"
                  step="any"
                  className={inputClass}
                  value={fadeOut}
                  onChange={(e) => setFadeOut(e.target.value)}
                />
              </label>
              <select
                aria-label="淡入淡出预设"
                className="p-2 rounded bg-surface-800 min-w-0"
                value=""
                onChange={(e) => {
                  setFadeIn(e.target.value);
                  setFadeOut(e.target.value);
                }}
              >
                <option value="" disabled>
                  首尾预设…
                </option>
                <option value="0">无淡变</option>
                <option value="0.2">0.2 秒</option>
                <option value="0.5">0.5 秒</option>
                <option value="1">1 秒</option>
                <option value="2">2 秒</option>
              </select>
            </div>
            <div className="h-9 relative overflow-hidden bg-surface-950 rounded">
              {asset.thumbnail_path && (
                <img
                  className="h-full w-full opacity-70"
                  src={toPlayableUrl(asset.thumbnail_path) ?? undefined}
                  alt="音频波形"
                />
              )}
              {valid && (
                <div
                  className="absolute top-0 bottom-0 bg-amber-400/20 border-x-2 border-amber-300"
                  style={{
                    left: (100 * a) / asset.duration_us + "%",
                    width: (100 * (end - at)) / asset.duration_us + "%",
                  }}
                >
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full">
                    <polyline
                      vectorEffect="non-scaling-stroke"
                      points={`0,${rampIn ? 99 : 3} ${(100 * rampIn) / duration},3 ${100 - (100 * rampOut) / duration},3 100,${rampOut ? 99 : 3}`}
                      stroke="#fcd34d"
                      fill="none"
                      strokeWidth="1.5"
                    />
                  </svg>
                </div>
              )}
            </div>
            <div aria-live="polite" className={valid ? "text-amber-200" : "text-rose-300"}>
              {valid
                ? `本集 ${formatTimecode(at)} – ${formatTimecode(end)}${end < at + b - a ? " · 超出片尾部分不播放" : ""}`
                : !validTime
                  ? "请把起点放在本集内，并检查素材入点和出点。"
                  : "淡入和淡出需要填写非负秒数。"}
              {valid && fade_in_us + fade_out_us > duration && (
                <p>
                  当前长度下等比缩短为淡入 {seconds(rampIn)} 秒、淡出 {seconds(rampOut)} 秒。
                </p>
              )}
              {error && <p>{error}</p>}
            </div>
            <audio
              ref={player}
              src={toPlayableUrl(asset.source_path) ?? undefined}
              preload="metadata"
              onTimeUpdate={(e) => {
                if (e.currentTarget.currentTime >= (a + end - at) / 1e6) e.currentTarget.pause();
              }}
            />
            <div className="flex items-center gap-4">
              <button
                type="button"
                disabled={!valid}
                className="text-amber-300 disabled:opacity-40"
                onClick={async () => {
                  const el = player.current;
                  if (!el) return;
                  if (!el.paused) {
                    el.pause();
                    return;
                  }
                  try {
                    el.volume = volumeAt(0);
                    el.currentTime = a / 1e6;
                    await el.play();
                  } catch {
                    setError("系统无法试听此素材，请检查文件路径或音频格式。");
                  }
                }}
              >
                试听 / 暂停
              </button>
              <button type="button" className="ml-auto" onClick={() => element.current?.close()}>
                取消
              </button>
              <button disabled={!valid} className="rounded px-4 py-2 bg-indigo-600 disabled:opacity-40">
                应用裁剪
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
