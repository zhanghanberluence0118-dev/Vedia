import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeftRight,
  Columns2,
  Pause,
  Play,
  SquareSplitHorizontal,
  X,
} from "lucide-react";
import { formatTimecode, frameUs, nearestFrame } from "../lib/time";
import type { Asset, Take } from "../types/vedia";
import { Modal } from "./Modal";
import { PreviewChoice, SourceMedia, useSourceMedia } from "./SourceMedia";

type Source = { asset: Asset; take: Take };
interface Props {
  current: Source;
  candidate: Source;
  choices?: Source[];
  fps: string;
  initialOffset: number;
  stale?: boolean;
  busy?: boolean;
  close: () => void;
  choose: (id: string) => void;
}

const CandidateSelect = memo(function CandidateSelect({
  choices,
  source,
  change,
}: {
  choices: Source[];
  source: Source;
  change: (selection: Source) => void;
}) {
  if (choices.length < 2)
    return (
      <span className="truncate" title={source.asset.file_name}>
        {source.take.label}
      </span>
    );
  return (
    <div className="compare-select">
      <select
        aria-label="候选版本"
        title={source.asset.file_name + " · 按 [ 或 ] 切换版本"}
        value={source.take.id}
        onChange={(e) => change(choices[e.target.selectedIndex])}
      >
        {choices.map(({ take }) => (
          <option value={take.id} key={take.id}>
            {take.label}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </div>
  );
});

export function TakeComparison({
  current,
  candidate,
  choices = [candidate],
  fps,
  initialOffset,
  stale,
  busy,
  close,
  choose,
}: Props) {
  const scrubber = useRef<HTMLInputElement>(null);
  // The modal has entered the top layer when this effect runs. Make the
  // first arrow press step both players, including while metadata loads.
  useLayoutEffect(() => scrubber.current?.focus({ preventScroll: true }), []);
  const [other, pick] = useState(candidate);
  const [pair, sideBySide] = useState(false);
  const [split, wipe] = useState(50);
  const [playing, play] = useState(false);
  const [failed, fail] = useState(false);
  const step = frameUs(fps);
  const duration = Math.min(...[current, other].map(({ take }) => take.trim_out_us - take.trim_in_us));
  // Both out points are exclusive. Count frames like the source monitor,
  // even if rounding the stored duration added a fraction of a microsecond.
  const last = Math.max(0, nearestFrame(duration, step) - 1);
  const [index, display] = useState(() =>
    Math.min(last, Math.max(0, nearestFrame(initialOffset, step))),
  );
  const frame = Math.min(last, index);
  // A lazy dialog can receive a key before React has replayed its mount
  // effects. Keep the latest requested frame, even before the next render.
  const requested = useRef(frame);
  const offset = Math.round(frame * step);
  const a = current.take.trim_in_us,
    b = other.take.trim_in_us;
  const left = useSourceMedia(current.asset, a + offset);
  const right = useSourceMedia(other.asset, b + offset);
  const blocked = left.unavailable || right.unavailable;
  const disabled = stale || busy || blocked || duration <= 0;
  const motion = current.asset.kind === "video" || other.asset.kind === "video";
  const adjacent = pair || blocked;
  function seek(request: number) {
    const next = Math.max(0, Math.min(last, request));
    requested.current = next;
    const us = Math.round(next * step);
    play(false);
    left.media.current?.pause();
    right.media.current?.pause();
    left.seek(a + us);
    right.seek(b + us);
    display(next);
  }
  function toggle() {
    if (playing) return seek(frame);
    if (disabled || !motion) return;
    if (frame === last) seek(0);
    fail(false);
    play(true);
  }
  useLayoutEffect(() => {
    seek(requested.current);
    fail(false);
  }, [other.take.id, left.preview.url, right.preview.url, disabled]);
  useEffect(() => {
    if (!playing) return;
    const players = [
      { el: left.media.current, start: a },
      { el: right.media.current, start: b },
    ].filter((item): item is { el: HTMLMediaElement; start: number } => !!item.el);
    if (!players.length) return;
    const [master, second] = players;
    let raf = 0,
      cancelled = false;
    // Decode at normal speed instead of setting currentTime every frame. Make
    // an occasional correction if a decoder falls behind. Pausing and stepping
    // always seek both sides to the exact same project-frame offset.
    function tick() {
      if (cancelled) return;
      const us = Math.max(0, Math.round(master.el.currentTime * 1e6) - master.start);
      if (us >= duration || players.some(({ el }) => el.ended)) {
        seek(last);
        return;
      }
      if (
        second &&
        !second.el.seeking &&
        Math.abs(second.el.currentTime * 1e6 - second.start - us) > step * 1.5
      )
        second.el.currentTime = (second.start + us) / 1e6;
      requested.current = Math.min(last, nearestFrame(us, step));
      display(requested.current);
      raf = requestAnimationFrame(tick);
    }
    void Promise.all(players.map(({ el }) => el.play()))
      .then(() => {
        if (!cancelled) raf = requestAnimationFrame(tick);
      })
      .catch(() => {
        if (cancelled) return;
        seek(frame);
        fail(true);
      });
    const hide = () => {
      if (document.hidden) seek(nearestFrame(master.el.currentTime * 1e6 - master.start, step));
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", hide);
      for (const { el } of players) el.pause();
    };
  }, [playing, other.take.id, left.preview.url, right.preview.url]);

  function key(e: KeyboardEvent<HTMLDivElement>) {
    if (
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.target instanceof HTMLSelectElement
    )
      return;
    const delta = e.shiftKey ? 10 : 1;
    if (
      (e.target as HTMLElement).classList.contains("compare-wipe") &&
      ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
    )
      return;
    switch (e.code) {
      case "Space":
        if (e.target instanceof HTMLButtonElement) return;
        if (!e.repeat) toggle();
        break;
      case "Comma":
      case "ArrowLeft":
        seek(requested.current - delta);
        break;
      case "Period":
      case "ArrowRight":
        seek(requested.current + delta);
        break;
      case "Home":
        seek(0);
        break;
      case "End":
        seek(last);
        break;
      case "BracketLeft":
      case "BracketRight": {
        const index = choices.findIndex(({ take }) => take.id === other.take.id);
        const direction = e.code === "BracketLeft" ? -1 : 1;
        if (choices.length > 1) pick(choices[(index + choices.length + direction) % choices.length]);
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <Modal label="版本对照" close={close} className="lib-dialog source-dialog compare-dialog">
      <div className="source-edit" onKeyDown={key}>
        <div className="source-header compare-header">
          <h2>版本对照</h2>
          <div className="compare-mode" role="group" aria-label="显示方式">
            <button aria-pressed={!adjacent} disabled={blocked} onClick={() => sideBySide(false)}>
              <SquareSplitHorizontal size={15} />
              分屏
            </button>
            <button aria-pressed={adjacent} onClick={() => sideBySide(true)}>
              <Columns2 size={15} />
              并排
            </button>
          </div>
          <button className="vd-icon" aria-label="关闭对照" title="关闭对照" onClick={close}>
            <X size={17} />
          </button>
        </div>
        <div className="compare-sources">
          <div>
            <span>当前</span>
            <span className="truncate" title={current.asset.file_name}>
              {current.take.label}
            </span>
            <PreviewChoice clip={left} prefix="当前" />
          </div>
          <div>
            <span>候选</span>
            <CandidateSelect choices={choices} source={other} change={pick} />
            <PreviewChoice clip={right} prefix="候选" />
          </div>
        </div>
        <div className="compare-stage" data-pair={adjacent || undefined}>
          <div className="compare-layer">
            <SourceMedia clip={left} />
          </div>
          <div
            className="compare-layer"
            style={adjacent ? undefined : { clipPath: "inset(0 0 0 " + split + "%)" }}
          >
            <SourceMedia clip={right} />
          </div>
          {!adjacent && (
            <>
              <div className="compare-divider" style={{ left: split + "%" }}>
                <ChevronsLeftRight size={23} />
              </div>
              <input
                type="range"
                aria-label="分屏位置"
                title="拖动分屏线 · 双击居中"
                className="compare-wipe"
                min={0}
                max={100}
                value={split}
                onDoubleClick={() => wipe(50)}
                onChange={(e) => wipe(+e.target.value)}
              />
            </>
          )}
        </div>
        {(current.take.note || other.take.note) && (
          <div className="compare-sources compare-notes">
            <div className="truncate" title={current.take.note}>
              {current.take.note}
            </div>
            <div className="truncate" title={other.take.note}>
              {other.take.note}
            </div>
          </div>
        )}
        <div className="compare-transport">
          <div className="source-playback">
            <button
              className="vd-icon"
              aria-label="对照上一帧"
              title="上一帧 (,)"
              onClick={() => seek(frame - 1)}
            >
              <ChevronLeft size={17} />
            </button>
            {motion && (
              <button
                className="vd-icon source-play"
                aria-label={playing ? "暂停对照" : "播放对照"}
                title="静音播放或暂停 (空格)"
                disabled={disabled}
                onClick={toggle}
              >
                {playing ? (
                  <Pause size={17} fill="currentColor" />
                ) : (
                  <Play size={17} fill="currentColor" />
                )}
              </button>
            )}
            <button
              className="vd-icon"
              aria-label="对照下一帧"
              title="下一帧 (.)"
              onClick={() => seek(frame + 1)}
            >
              <ChevronRight size={17} />
            </button>
          </div>
          <div className="source-clock">
            {formatTimecode(offset)}
            <span className="source-total"> / {formatTimecode(duration)}</span>
          </div>
          <input
            type="range"
            ref={scrubber}
            aria-label="对照帧"
            min={0}
            max={last}
            value={frame}
            aria-valuetext={formatTimecode(offset)}
            onChange={(e) => seek(+e.target.value)}
          />
        </div>
        <div className="source-footer">
          {stale || failed ? (
            <span className="source-issue" role="alert">
              {stale ? "工程或镜头已变化，请重新打开。" : "无法同步播放，可逐帧检查。"}
            </span>
          ) : (
            <span className="source-hint">按各自入点对齐 · 静音比较共同区间</span>
          )}
          <div className="source-actions">
            <button className="vd-button is-quiet" title={"保留 " + current.take.label} onClick={close}>
              <span className="truncate">保留 {current.take.label}</span>
            </button>
            <button
              className="vd-button is-primary"
              title={"选用 " + other.take.label}
              disabled={disabled}
              onClick={() => choose(other.take.id)}
            >
              <span className="truncate">选用 {other.take.label}</span>
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
