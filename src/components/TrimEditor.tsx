import { Columns2, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePreviewVideoRef } from "../lib/browserMediaVideo";
import { useWorkbenchCommand } from "../lib/commands";
import { usePreviewMedia } from "../lib/preview";
import { formatTimecode, normalizePositionInput } from "../lib/time";
import { trimPlan, type TrimRequest } from "../lib/trim";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset } from "../types/vedia";
import { Modal, hasBlockingModal } from "./Modal";
import { acceptsTimelineShortcut } from "./useTimelineView";

function Boundary({
  asset,
  time,
  label,
  title,
}: {
  asset: Asset;
  time: number;
  label: string;
  title: string;
}) {
  const preview = usePreviewMedia(asset);
  const ref = usePreviewVideoRef(preview.url);
  useLayoutEffect(() => {
    const video = ref.current!;
    const update = () => {
      video.currentTime = Math.max(0, time) / 1e6;
    };
    if (video.readyState >= 1) update();
    else video.addEventListener("loadedmetadata", update, { once: true });
    return () => video.removeEventListener("loadedmetadata", update);
  }, [time, preview.url]);

  return (
    <figure>
      <figcaption>
        <strong>{label}</strong>
        <span title={title}>{title}</span>
        <time>{formatTimecode(time)}</time>
      </figcaption>
      <div>
        <video
          ref={ref}
          aria-label={title + "的" + label}
          src={preview.url ?? undefined}
          onError={preview.onError}
          muted
          playsInline
          preload={preview.url?.startsWith("blob:") ? "metadata" : "auto"}
        />
        {(preview.status === "preparing" || preview.status === "error") && (
          <p role="status">{preview.message}</p>
        )}
      </div>
    </figure>
  );
}

function signed(value: number) {
  return (value > 0 ? "+" : "") + value;
}

function Editor({ initial, close }: { initial: TrimRequest; close: () => void }) {
  const [request, setRequest] = useState(initial);
  const [draft, setDraft] = useState<string | null>(null);
  const description = useId();
  const warning = useId();
  const slider = useRef<HTMLInputElement>(null);
  const shots = useMemo(() => assembleEpisode(initial.project), [initial.project]);
  const plan = trimPlan(shots, request);
  const stale = useWorkbenchStore((s) => s.project !== initial.project || !!s.busyLabel);
  function offset(value: string) {
    if ("error" in plan) return;
    const text = normalizePositionInput(value);
    if (/^[+-]?\d+$/.test(text) && +text >= plan.min && +text <= plan.max) return +text;
  }
  const valid = draft === null || offset(draft) !== undefined;
  const stepTo = (frames: number) => {
    setDraft(null);
    setRequest({ ...request, frames });
  };
  const applicable = valid && !stale && !("error" in plan) && !!request.frames;
  const apply = () => {
    if (!applicable) return;
    useWorkbenchStore.getState().applyTrim(request);
    close();
  };
  const move = (d: number) => {
    if ("error" in plan) return;
    stepTo(Math.max(plan.min, Math.min(plan.max, request.frames + d)));
  };
  useLayoutEffect(() => {
    slider.current?.focus({ preventScroll: true });
  }, []);

  return (
    <Modal label="双画面精修" describedBy={description} close={close} className="vtl-trim">
      <div
        onKeyDown={(e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || e.defaultPrevented)
            return;
          if (e.target instanceof HTMLInputElement && e.target.type === "text") return;
          if (["ArrowLeft", "ArrowRight", "Comma", "Period"].includes(e.code)) {
            e.preventDefault();
            move((e.shiftKey ? 10 : 1) * (["ArrowLeft", "Comma"].includes(e.code) ? -1 : 1));
          } else if (e.key === "Enter" && e.target === slider.current) {
            e.preventDefault();
            apply();
          }
        }}
      >
        <div className="vtl-trim-heading">
          <h2>双画面精修</h2>
          <div role="group" aria-label="精修方式">
            {(["roll", "slip"] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={request.mode === mode}
                onClick={() => {
                  if (request.mode !== mode) {
                    setDraft(null);
                    setRequest({ ...request, mode, frames: 0 });
                  }
                }}
              >
                {mode === "roll" ? "滚动修剪" : "滑移画面"}
              </button>
            ))}
          </div>
          <button className="vd-icon" aria-label="关闭精修" onClick={close}>
            <X size={16} />
          </button>
        </div>
        {"error" in plan ? (
          <p id={description} className="vtl-trim-error">
            {plan.error}
          </p>
        ) : (
          <>
            <div className="vtl-boundaries">
              <Boundary
                key={"a" + plan.a.asset.id}
                asset={plan.a.asset}
                title={plan.a.shot.title}
                label={plan.roll ? "前镜末帧" : "首帧"}
                time={plan.left}
              />
              <Boundary
                key={"b" + plan.b.asset.id}
                asset={plan.b.asset}
                title={plan.b.shot.title}
                label={plan.roll ? "后镜首帧" : "末帧"}
                time={plan.right}
              />
            </div>
            <div className="vtl-trim-slider">
              <span>{signed(plan.min)} 帧</span>
              <input
                ref={slider}
                aria-label="精修帧偏移"
                aria-valuetext={signed(request.frames) + " 帧"}
                type="range"
                min={plan.min}
                max={plan.max}
                disabled={plan.max === plan.min}
                value={request.frames}
                onChange={(e) => stepTo(e.target.valueAsNumber)}
              />
              <span>{signed(plan.max)} 帧</span>
            </div>
            <div className="vtl-trim-steps">
              {[-10, -1, 0, 1, 10].map((n) =>
                n ? (
                  <button
                    className="vd-button"
                    key={n}
                    disabled={n < 0 ? request.frames <= plan.min : request.frames >= plan.max}
                    onClick={() => move(n)}
                  >
                    {signed(n)} 帧
                  </button>
                ) : (
                  <label key={n}>
                    <input
                      type="text"
                      aria-label="输入帧偏移"
                      inputMode="numeric"
                      aria-invalid={!valid}
                      aria-describedby={valid ? undefined : warning}
                      value={draft ?? signed(request.frames)}
                      disabled={plan.min === plan.max}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        const text = e.currentTarget.value;
                        const frames = offset(text);
                        setDraft(text);
                        if (frames !== undefined) setRequest({ ...request, frames });
                      }}
                      onBlur={() => {
                        // Losing focus must not silently revive a previous, valid edit.
                        if (valid) setDraft(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
                        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                          e.preventDefault();
                          if (valid) move((e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
                        } else if (e.key === "Enter" && valid) {
                          e.preventDefault();
                          slider.current?.focus();
                        }
                      }}
                    />
                    帧
                  </label>
                ),
              )}
              <button
                className="vd-button is-quiet"
                disabled={!request.frames && valid}
                onClick={() => stepTo(0)}
              >
                复位
              </button>
            </div>
            <p id={description} className="vtl-trim-note">
              {plan.roll ? (
                <>
                  <strong>切点 {formatTimecode(plan.at)}</strong>
                  后镜配音和字幕从新切点开始，本集总时长不变。
                </>
              ) : (
                <>画面和原声同步滑移，配音、字幕和镜头时长保持不变。</>
              )}
            </p>
            {plan.min === plan.max && (
              <p className="vtl-trim-warning">没有可用余量。请先在源监视器裁掉部分片头或片尾。</p>
            )}
            {!valid && (
              <p id={warning} role="alert">
                请输入 {plan.min} 到 {plan.max} 之间的整数。
              </p>
            )}
          </>
        )}
        {stale && <p role="alert">工程状态已变化，请关闭后重试。</p>}
        <footer className="vd-modal-actions">
          <span>← → 逐帧　Shift 加速　Esc 取消</span>
          <button className="vd-button" onClick={close}>
            取消
          </button>
          <button className="vd-button is-primary" disabled={!applicable} onClick={apply}>
            应用精修
          </button>
        </footer>
      </div>
    </Modal>
  );
}

export function TrimEditor() {
  const [initial, setInitial] = useState<TrimRequest | null>(null);
  const open = useCallback(() => {
    const { project, playheadUs: time, busyLabel, setIsPlaying } = useWorkbenchStore.getState();
    if (busyLabel || hasBlockingModal()) return;
    setIsPlaying(false);
    const request: TrimRequest = { project, time, frames: 0, mode: "roll" };
    const shots = assembleEpisode(project);
    const roll = trimPlan(shots, request);
    const slip = trimPlan(shots, { ...request, mode: "slip" });
    if (("error" in roll || roll.min === roll.max) && !("error" in slip) && slip.min !== slip.max)
      request.mode = "slip";
    setInitial(request);
  }, []);
  useWorkbenchCommand("trim", open);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.code !== "KeyT" ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.repeat ||
        !acceptsTimelineShortcut(e)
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
        className="vtl-action"
        onClick={open}
        aria-label="双画面精修"
        aria-keyshortcuts="T"
        title="滚动修剪 / 滑移画面 (T)"
      >
        <Columns2 size={16} />
        <span>精修</span>
      </button>
      {initial && <Editor initial={initial} close={() => setInitial(null)} />}
    </>
  );
}
