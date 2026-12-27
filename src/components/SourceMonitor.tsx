import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { formatTimecode } from "../lib/time";
import { sourceGrid, validTrim, type SourceTrim } from "../lib/source";
import { toPlayableUrl } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Take } from "../types/vedia";

export interface SourceSession extends Pick<SourceTrim, "project" | "shotId" | "slot"> {
  take: Take;
  asset: Asset;
  active: boolean;
}

export function SourceMonitor({ session, close }: { session: SourceSession; close: () => void }) {
  const { take, asset, project, shotId, slot, active } = session;
  const duration = asset.duration_us;
  const grid = useMemo(
    () => sourceGrid(duration, project.settings.fps),
    [duration, project.settings.fps],
  );
  const url = toPlayableUrl(asset.source_path);
  const waveform = asset.kind === "audio" ? toPlayableUrl(asset.thumbnail_path) : null;
  const original = { start: take.trim_in_us, end: take.trim_out_us };
  const [{ start, end }, range] = useState(original);
  const [time, display] = useState(original.start);
  const [playing, play] = useState(false);
  const [loop, repeat] = useState(false);
  const [muted, mute] = useState(!!take.muted);
  const [failed, fail] = useState(!url);
  const cursor = useRef(time);
  const dialog = useRef<HTMLDialogElement>(null);
  const media = useRef<HTMLMediaElement | null>(null);
  const stale = useWorkbenchStore((s) => s.project !== project || s.selectedShotId !== shotId);
  const busy = useWorkbenchStore((s) => s.busyLabel);
  const changed = start !== original.start || end !== original.end;
  const valid = validTrim(start, end, duration);
  const disabled = !!busy || failed || stale || !valid;

  function position(us: number) {
    cursor.current = us;
    display(us);
  }
  function pause() {
    media.current?.pause();
    play(false);
  }
  function seek(us: number) {
    pause();
    const t = Math.max(0, Math.min(duration - 1, us));
    position(t);
    if (media.current?.readyState) media.current.currentTime = t / 1e6;
  }
  function step(delta: number) {
    seek(grid.at(Math.min(grid.count - 1, grid.frameAt(cursor.current) + delta)));
  }
  function mark(side: "in" | "out") {
    pause();
    const index = grid.frameAt(cursor.current);
    if (side === "in") {
      const at = grid.at(index);
      range({ start: at, end: at >= end ? duration : end });
      seek(at);
    } else {
      const until = grid.at(index + 1);
      range({ start: until <= start ? 0 : start, end: until });
      seek(grid.at(index));
    }
  }
  function toggle() {
    if (playing) {
      pause();
      return;
    }
    if (!valid || failed) return;
    const us = cursor.current;
    if (us < start || us >= end || us >= grid.endFrame(end)) seek(start);
    const el = media.current;
    if (el)
      void el.play().catch((e) => {
        if (e.name !== "AbortError" && media.current === el) {
          fail(true);
          play(false);
        }
      });
    play(true);
  }

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const player = el.querySelector<HTMLMediaElement>("audio,video");
    media.current = player;
    if (player && url) {
      player.volume = Math.max(0, Math.min(1, take.volume));
      player.src = url;
    }
    function hide() {
      if (document.hidden) pause();
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      el.close();
      media.current = null;
      if (player) {
        player.pause();
        player.removeAttribute("src");
        player.load();
      }
    };
  }, [url, take.volume]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let origin = performance.now() - cursor.current / 1000;
    const tick = () => {
      const el = media.current;
      const now = Math.round(el ? el.currentTime * 1e6 : (performance.now() - origin) * 1000);
      if (now >= end || el?.ended) {
        if (!loop) {
          seek(Math.max(start, grid.endFrame(end)));
          return;
        }
        position(start);
        origin = performance.now() - start / 1000;
        if (el) {
          el.currentTime = start / 1e6;
          if (el.paused) void el.play().catch(() => play(false));
        }
      } else position(now);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, start, end, loop, grid]);

  function apply(choose: boolean) {
    if (disabled) return;
    pause();
    useWorkbenchStore
      .getState()
      .applySourceTrim({
        project,
        shotId,
        slot,
        takeId: take.id,
        trim_in_us: start,
        trim_out_us: end,
        choose,
      });
    close();
  }

  function key(e: KeyboardEvent<HTMLDialogElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const delta = e.shiftKey ? 10 : 1;
    switch (e.code) {
      case "Space":
        if (!e.repeat) toggle();
        break;
      case "KeyI":
        if (!e.repeat) mark("in");
        break;
      case "KeyO":
        if (!e.repeat) mark("out");
        break;
      case "Comma":
      case "ArrowLeft":
        step(-delta);
        break;
      case "Period":
      case "ArrowRight":
        step(delta);
        break;
      case "Home":
        seek(0);
        break;
      case "End":
        seek(grid.at(grid.count - 1));
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
  const controls = {
    muted,
    preload: "metadata",
    onLoadedMetadata: () => {
      if (media.current) media.current.currentTime = cursor.current / 1e6;
    },
    onError: () => {
      if (media.current) {
        fail(true);
        pause();
      }
    },
  };
  const button =
    "p-1.5 rounded hover:bg-surface-700 text-slate-300 hover:text-white disabled:opacity-40";
  const markStyle = "px-2 py-1 rounded bg-surface-800 hover:bg-surface-700 text-sky-200";
  const pct = (us: number) => (100 * us) / Math.max(1, duration) + "%";
  return (
    <dialog
      ref={dialog}
      aria-label="源监视器"
      onCancel={close}
      onKeyDown={key}
      className="w-[min(820px,92vw)] max-h-[94vh] overflow-y-auto bg-surface-900 text-slate-200 text-xs rounded-xl border border-surface-700 shadow-2xl backdrop:bg-black/75"
    >
      <div className="flex items-center gap-3 px-4 py-2.5">
        <strong className="text-sm shrink-0">源监视器</strong>
        <span className="px-2 py-1 bg-indigo-500/15 text-indigo-200 rounded shrink-0">
          {active ? "当前" : "候选"} · {take.label}
        </span>
        <span title={asset.file_name} className="truncate flex-1 text-slate-400">
          {asset.file_name}
        </span>
        <button className={button} onClick={close} aria-label="关闭源监视器">
          <X size={16} />
        </button>
      </div>
      <div
        className={`bg-black flex items-center justify-center relative ${asset.kind === "audio" ? "h-[25vh]" : "h-[min(49vh,450px)]"}`}
      >
        {asset.kind === "video" ? (
          <video {...controls} playsInline className="w-full h-full object-contain" />
        ) : asset.kind === "image" ? (
          <img
            className="w-full h-full object-contain"
            src={url ?? undefined}
            alt={asset.file_name}
            onError={() => fail(true)}
          />
        ) : (
          <>
            <audio {...controls} />
            {waveform ? (
              <img alt="" className="w-full h-full" src={waveform} />
            ) : (
              <AudioLines size={44} className="text-emerald-300" />
            )}
            <div style={{ left: pct(time) }} className="absolute inset-y-0 w-px bg-rose-400" />
          </>
        )}
        {failed && (
          <p
            role="alert"
            className="absolute inset-0 flex items-center justify-center bg-black/90 text-amber-300"
          >
            无法预览，请检查素材或重新连接文件。
          </p>
        )}
      </div>
      <div className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <span aria-label="源片时间" className="font-mono tabular-nums text-sky-300">
            {formatTimecode(time)}
          </span>
          <span className="font-mono text-slate-400">/ {formatTimecode(duration)}</span>
          <div className="flex-1" />
          <button className={button} title="上一帧 (,)" onClick={() => step(-1)}>
            <ChevronLeft size={15} />
          </button>
          <button
            className="p-2 rounded-full bg-indigo-600 text-white disabled:opacity-50"
            disabled={failed || !valid}
            aria-label={playing ? "暂停源片" : "播放源片"}
            onClick={toggle}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <button className={button} title="下一帧 (.)" onClick={() => step(1)}>
            <ChevronRight size={15} />
          </button>
          <button
            aria-label="循环源片区间"
            aria-pressed={loop}
            onClick={() => repeat(!loop)}
            className={button + " aria-pressed:bg-sky-600/30 aria-pressed:text-sky-300"}
          >
            <Repeat size={14} />
          </button>
          <div className="flex-1" />
          {asset.has_audio ? (
            <button
              className={button + " flex items-center gap-1"}
              aria-label="仅试听静音"
              aria-pressed={muted}
              onClick={() => mute(!muted)}
              title="只影响源监视器试听，最高 100%"
            >
              {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              {muted ? "静音" : "试听 " + Math.round(Math.min(1, take.volume) * 100) + "%"}
            </button>
          ) : (
            <span className="text-slate-500">无音轨</span>
          )}
        </div>
        <div className="relative h-5 bg-surface-800 rounded overflow-hidden">
          <div
            className="absolute h-full border-x-2 border-sky-300 bg-sky-400/25"
            style={{ left: pct(start), width: pct(end - start) }}
          />
          <div className="absolute h-full w-0.5 bg-rose-400" style={{ left: pct(time) }} />
          <input
            type="range"
            aria-label="源片帧"
            className="absolute inset-0 w-full h-full cursor-ew-resize opacity-0 focus-visible:opacity-70"
            min={0}
            max={grid.count - 1}
            value={grid.frameAt(time)}
            aria-valuetext={formatTimecode(time)}
            onChange={(e) => seek(grid.at(+e.target.value))}
          />
        </div>
        <div className="flex items-center gap-2">
          <button className={markStyle} onClick={() => mark("in")}>
            入点 I
          </button>
          <button className="font-mono text-sky-300" title="跳到入点" onClick={() => seek(start)}>
            {formatTimecode(start)}
          </button>
          <span className="mx-auto text-slate-400">
            选段 <span className="font-mono text-slate-200">{formatTimecode(end - start)}</span>
          </span>
          <button
            className="font-mono text-sky-300"
            title="跳到出点前一帧"
            onClick={() => seek(grid.endFrame(end))}
          >
            {formatTimecode(end)}
          </button>
          <button className={markStyle} title="包含当前帧" onClick={() => mark("out")}>
            出点 O
          </button>
          <button
            className={button}
            onClick={() => {
              range({ start: 0, end: duration });
              seek(0);
            }}
          >
            全片
          </button>
          <button
            className={button + " flex items-center gap-1"}
            onClick={() => {
              range(original);
              seek(original.start);
            }}
          >
            <RotateCcw size={12} />
            复位
          </button>
        </div>
        {take.note && (
          <p className="text-sky-200 truncate" title={take.note}>
            {take.note}
          </p>
        )}
        <div className="flex items-center gap-3 pt-3 border-t border-surface-700">
          <span className="flex-1 text-[11px] text-slate-400">
            {stale ? (
              <span role="alert" className="text-amber-300">
                工程已变化，请重新打开。
              </span>
            ) : !valid ? (
              <span role="alert" className="text-amber-300">
                请至少保留 0.1 秒
              </span>
            ) : (
              "空格播放 · ← → 逐帧 · 出点含当前帧"
            )}
          </span>
          <button className={button} onClick={close}>
            取消
          </button>
          <button
            className={`px-3 py-2 rounded disabled:opacity-40 ${active ? "bg-indigo-600 text-white" : "bg-surface-700"}`}
            disabled={disabled || !changed}
            onClick={() => apply(false)}
          >
            应用裁剪
          </button>
          {!active && (
            <button
              className="px-3 py-2 rounded disabled:opacity-40 bg-indigo-600 text-white hover:bg-indigo-500"
              disabled={disabled}
              onClick={() => apply(true)}
            >
              裁剪并选用
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
