import { useEffect, useId, useRef, useState } from "react";
import { Pause, Play, Scissors, X } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { envelope, ramps } from "../lib/audio";
import { formatTimecode, frameUs, nearestFrame } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, AssembledShot, BgmClip, Project } from "../types/vedia";
import { Modal } from "./Modal";

const seconds = (us: number) => String(us / 1e6);
const micros = (s: string) => (s.trim() ? Math.round(Number(s) * 1e6) : NaN);

interface Props {
  clip: BgmClip;
  asset: Asset;
  shots: AssembledShot[];
  total: number;
}

export function MusicTiming(props: Props) {
  const [initial, setInitial] = useState<(Props & { project: Project }) | null>(null);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  return (
    <>
      <button
        className="vtl-music-trigger"
        title="配乐定位与裁剪"
        aria-label="配乐定位与裁剪"
        disabled={busy}
        onClick={() => {
          const state = useWorkbenchStore.getState();
          state.setIsPlaying(false);
          setInitial({ ...props, project: state.project });
        }}
      >
        <Scissors size={15} />
        <span>定位与裁剪</span>
      </button>
      {initial && <Timing {...initial} close={() => setInitial(null)} />}
    </>
  );
}

function Timing({
  clip,
  asset,
  shots,
  total,
  project,
  close,
}: Props & { project: Project; close: () => void }) {
  const player = useRef<HTMLAudioElement>(null);
  const cursor = useRef<HTMLInputElement>(null);
  const needle = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const [start, setStart] = useState(seconds(clip.timeline_start_us));
  const [head, setHead] = useState(seconds(clip.trim_in_us));
  const [tail, setTail] = useState(seconds(clip.trim_out_us));
  const [fadeIn, setFadeIn] = useState(seconds(clip.fade_in_us ?? 0));
  const [fadeOut, setFadeOut] = useState(seconds(clip.fade_out_us ?? 0));
  const [error, setError] = useState("");
  const stale = useWorkbenchStore((s) => s.project !== project || !!s.busyLabel);
  const prompt = useId();
  const frame = frameUs(project.settings.fps);
  const fade_in_us = micros(fadeIn);
  const fade_out_us = micros(fadeOut);
  const at = micros(start),
    a = micros(head),
    b = micros(tail);
  const validTime =
    [at, a, b].every(Number.isSafeInteger) &&
    at >= 0 &&
    at < total &&
    a >= 0 &&
    a < b &&
    b <= asset.duration_us;
  const valid = validTime && [fade_in_us, fade_out_us].every((t) => Number.isSafeInteger(t) && t >= 0);
  const end = Math.min(total, at + b - a);
  const duration = end - at;
  const { head: rampIn, tail: rampOut } = ramps({ fade_in_us, fade_out_us }, duration);
  const volumeAt = (elapsed: number) =>
    Math.min(1, clip.volume) * envelope({ fade_in_us, fade_out_us }, duration, elapsed);

  function showTime(time: number) {
    if (!cursor.current || !needle.current) return;
    const us = Math.round(Math.max(a, Math.min(a + duration, time)));
    cursor.current.value = String(us);
    cursor.current.setAttribute("aria-valuetext", formatTimecode(us));
    needle.current.style.left = (100 * us) / asset.duration_us + "%";
  }
  function seek(time: number) {
    const us = Math.max(a, Math.min(a + duration, time));
    showTime(us);
    if (player.current && player.current.readyState >= 1) player.current.currentTime = us / 1e6;
  }
  useEffect(() => {
    const el = player.current;
    if (!el) return;
    el.pause();
    setError("");
    if (!valid || stale) return;
    showTime(a);
    let raf = 0;
    const tick = () => {
      const elapsed = el.currentTime * 1e6 - a;
      showTime(a + elapsed);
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
  }, [valid, stale, at, a, b, duration, clip.volume, fade_in_us, fade_out_us]);

  async function audition() {
    const el = player.current;
    if (!el || !valid || stale) return;
    if (!el.paused) return el.pause();
    const time = cursor.current?.valueAsNumber ?? a;
    const from = time >= a && time < a + duration ? time : a;
    try {
      el.volume = volumeAt(from - a);
      el.currentTime = from / 1e6;
      await el.play();
      setError("");
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError("系统无法试听此素材，请检查文件路径或音频格式。");
    }
  }

  function apply() {
    const state = useWorkbenchStore.getState();
    if (!valid || state.project !== project || state.busyLabel) return;
    if (
      at !== clip.timeline_start_us ||
      a !== clip.trim_in_us ||
      b !== clip.trim_out_us ||
      fade_in_us !== (clip.fade_in_us ?? 0) ||
      fade_out_us !== (clip.fade_out_us ?? 0)
    ) {
      state.updateBgm(clip.id, {
        timeline_start_us: at,
        trim_in_us: a,
        trim_out_us: b,
        fade_in_us,
        fade_out_us,
      });
    }
    close();
  }

  function field(label: string, value: string, set: (value: string) => void, limit?: number) {
    return (
      <label>
        {label}（秒）
        <input
          aria-label={label.startsWith("淡") ? label + "时长" : label}
          type="number"
          min="0"
          max={limit != null ? seconds(limit) : undefined}
          step="any"
          value={value}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const index = nearestFrame(micros(value) || 0, frame);
            const step = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1);
            set(
              seconds(
                Math.max(
                  0,
                  Math.min(limit ?? Number.MAX_SAFE_INTEGER, Math.round((index + step) * frame)),
                ),
              ),
            );
          }}
        />
      </label>
    );
  }

  return (
    <Modal label="配乐定位与裁剪" className="vtl-timing" close={close} describedBy={prompt}>
      <div className="vtl-timing-title">
        <h2>配乐定位与裁剪</h2>
        <button className="vd-icon" aria-label="关闭配乐编辑" onClick={close}>
          <X size={16} />
        </button>
      </div>
      <p className="vtl-timing-summary">
        <span title={clip.label}>{clip.label}</span>
        {formatTimecode(asset.duration_us)}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <div className="vtl-timing-wave">
          {asset.thumbnail_path && (
            <img src={toPlayableUrl(asset.thumbnail_path) ?? undefined} alt="音频波形" />
          )}
          {valid && (
            <>
              <div
                className="vtl-timing-range"
                style={{
                  left: (100 * a) / asset.duration_us + "%",
                  width: (100 * duration) / asset.duration_us + "%",
                }}
              >
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
                  <polyline
                    vectorEffect="non-scaling-stroke"
                    points={
                      "0," +
                      (rampIn ? 99 : 3) +
                      " " +
                      (100 * rampIn) / duration +
                      ",3 " +
                      (100 - (100 * rampOut) / duration) +
                      ",3 100," +
                      (rampOut ? 99 : 3)
                    }
                    stroke="currentColor"
                    fill="none"
                    strokeWidth="1.5"
                  />
                </svg>
              </div>
              <span ref={needle} />
              <input
                type="range"
                aria-label="试听位置"
                title="点击波形定位试听，按左右键逐帧移动"
                ref={cursor}
                min="0"
                max={asset.duration_us}
                step="1"
                disabled={stale}
                onChange={(e) => seek(e.target.valueAsNumber)}
                onKeyDown={(e) => {
                  if (e.key === " ") {
                    e.preventDefault();
                    if (!e.repeat) void audition();
                  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    e.preventDefault();
                    seek(
                      e.currentTarget.valueAsNumber +
                        (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1) * frame,
                    );
                  }
                }}
              />
            </>
          )}
        </div>
        <div className="vtl-timing-fields">
          {field("本集起点", start, setStart, total - 1)}
          <button
            className="vd-button"
            type="button"
            onClick={() => setStart(seconds(useWorkbenchStore.getState().playheadUs))}
          >
            对齐播放头
          </button>
          <select aria-label="对齐镜头" value="" onChange={(e) => setStart(e.target.value)}>
            <option value="" disabled>
              对齐镜头…
            </option>
            {shots.map((s) => (
              <option value={seconds(s.timeline_start_us)} key={s.shot_id}>
                {s.scene_number} · {s.title}
              </option>
            ))}
          </select>
          {field("素材入点", head, setHead, asset.duration_us)}
          {field("素材出点", tail, setTail, asset.duration_us)}
          <button
            className="vd-button"
            type="button"
            onClick={() => {
              setHead("0");
              setTail(seconds(asset.duration_us));
            }}
          >
            还原全曲
          </button>
          {field("淡入", fadeIn, setFadeIn)}
          {field("淡出", fadeOut, setFadeOut)}
          <select
            aria-label="淡入淡出预设"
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
            {[0.2, 0.5, 1, 2].map((n) => (
              <option value={n} key={n}>
                {n} 秒
              </option>
            ))}
          </select>
        </div>
        <div
          id={prompt}
          className="vtl-timing-note"
          aria-live="polite"
          data-invalid={!valid || stale || undefined}
        >
          {stale
            ? "工程状态已变化，请关闭后重试。"
            : valid
              ? "本集 " +
                formatTimecode(at) +
                " – " +
                formatTimecode(end) +
                (end < at + b - a ? " · 超出片尾部分不播放" : "")
              : !validTime
                ? "请把起点放在本集内，并检查素材入点和出点。"
                : "淡入和淡出需要填写非负秒数。"}
          {valid && fade_in_us + fade_out_us > duration && (
            <p>
              当前长度下等比缩短为淡入 {seconds(Math.round(rampIn / 1000) * 1000)} 秒、淡出{" "}
              {seconds(Math.round(rampOut / 1000) * 1000)} 秒。
            </p>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
        <audio
          ref={player}
          src={toPlayableUrl(asset.source_path) ?? undefined}
          preload="metadata"
          onPlaying={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => {
            if (e.currentTarget.currentTime >= (a + duration) / 1e6) e.currentTarget.pause();
          }}
        />
        <footer className="vd-modal-actions">
          <button
            type="button"
            disabled={!valid || stale}
            className="vd-button is-quiet"
            aria-pressed={playing}
            onClick={audition}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}试听 / 暂停
          </button>
          <button type="button" className="vd-button" onClick={close}>
            取消
          </button>
          <button type="submit" disabled={!valid || stale} className="vd-button is-primary">
            应用裁剪
          </button>
        </footer>
      </form>
    </Modal>
  );
}
