import { invoke } from "@tauri-apps/api/core";
import { AudioLines, LocateFixed, RefreshCw, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { errorMessage, isTauriEnv } from "../lib/api";
import { analyzeBrowserMix, peakLabel, type MixReport } from "../lib/mixAnalysis";
import { seekTo } from "../lib/monitor";
import { formatTimecode, uid } from "../lib/time";
import { markedBounds } from "../lib/transport";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";

function SamplePeak({ label, level }: { label: string; level: number }) {
  const db = level > 0 ? 20 * Math.log10(level) : -Infinity;
  const width = Math.max(0, Math.min(100, (100 * (db + 60)) / 72));
  return (
    <div className="mix-peak-side" data-over={level > 1 || undefined}>
      <span>{label}</span>
      <span className="mix-peak-scale" aria-hidden>
        <i style={{ width: width + "%" }} />
      </span>
      <span>{peakLabel(level)} dBFS</span>
    </div>
  );
}

function Reading({ report }: { report: MixReport }) {
  const { left, right, peakUs, firstOverUs, overSamples, sampleRate } = report;
  return (
    <div className="mix-reading" role="status" aria-label="混音峰值结果">
      <SamplePeak label="L" level={left} />
      <SamplePeak label="R" level={right} />
      <div className="mix-places">
        <span>{sampleRate / 1000} kHz</span>
        {left === 0 && right === 0 ? (
          <span>静音</span>
        ) : (
          <button className="mix-locate" aria-label="定位最高峰" onClick={() => seekTo(peakUs)}>
            <LocateFixed size={13} />
            最高峰 <time>{formatTimecode(peakUs)}</time>
          </button>
        )}
      </div>
      {firstOverUs !== null && (
        <div className="mix-places mix-over">
          <span>{overSamples.toLocaleString()} 个采样帧超限</span>
          <button className="mix-locate" aria-label="定位首次超限" onClick={() => seekTo(firstOverUs)}>
            <LocateFixed size={13} />
            首次 <time>{formatTimecode(firstOverUs)}</time>
          </button>
        </div>
      )}
    </div>
  );
}

// The monitor may be attenuated or soloed. Analyze the pre-encoding mix,
// never the volume of a player. An edit invalidates even an in-flight result.
export function MixCheck({ totalUs, hasTracks }: { totalUs: number; hasTracks: boolean }) {
  const project = useStore((s) => s.project);
  const marks = useStore((s) => s.marks);
  const busy = useStore((s) => !!s.busyLabel);
  const range = markedBounds(marks, totalUs);
  const startUs = range?.startUs ?? 0,
    endUs = range?.endUs ?? totalUs;
  const long = endUs - startUs > 60e6;
  const run = useRef<AbortController>();
  const [progress, setProgress] = useState<number | null>(null);
  const [reading, setReading] = useState<MixReport>();
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const active = progress != null;

  useLayoutEffect(() => {
    setReading(undefined);
    setProgress(null);
    setError("");
    return () => {
      run.current?.abort();
      run.current = undefined;
    };
  }, [project, startUs, endUs]);
  useLayoutEffect(() => {
    if (reading || error) box.current?.scrollIntoView({ block: "nearest" });
  }, [reading, error]);

  async function measure() {
    if (active) {
      run.current?.abort();
      run.current = undefined;
      setProgress(null);
      return;
    }
    if (
      busy ||
      !hasTracks ||
      !totalUs ||
      long ||
      run.current ||
      useStore.getState().project !== project
    )
      return;
    const request = new AbortController();
    const { signal } = request;
    const jobId = uid();
    const cancel = () => {
      void invoke("cancel_mix", { jobId }).catch(() => {});
    };
    const interval = { startUs, endUs };
    const alive = () => !signal.aborted && run.current === request;
    run.current = request;
    setError("");
    setReading(undefined);
    setProgress(0);
    useStore.getState().setIsPlaying(false);
    try {
      const native = isTauriEnv();
      if (native) signal.addEventListener("abort", cancel, { once: true });
      const report = native
        ? await invoke<MixReport>("analyze_mix", { project, range: interval, jobId })
        : await analyzeBrowserMix(project, interval, signal, (n) => {
            if (alive()) setProgress(n);
          });
      if (alive()) setReading(report);
    } catch (e) {
      if (alive()) setError(errorMessage(e));
    } finally {
      signal.removeEventListener("abort", cancel);
      if (alive()) {
        setProgress(null);
        run.current = undefined;
      }
    }
  }
  return (
    <div className="mix-check" ref={box}>
      <div className="mix-check-head">
        <div>
          <strong>{range ? "选段" : "整集"}采样峰值</strong>
          <p>
            {formatTimecode(startUs)} – {formatTimecode(endUs)}
          </p>
        </div>
        <button
          className="mix-action"
          onClick={measure}
          disabled={!totalUs || !hasTracks || busy || long}
          aria-label={active ? "取消检查峰值" : "检查峰值"}
        >
          {active ? (
            <>
              <Square size={11} fill="currentColor" />
              取消{progress ? " " + progress + "%" : ""}
            </>
          ) : reading ? (
            <>
              <RefreshCw size={13} />
              重新检查
            </>
          ) : (
            <>
              <AudioLines size={15} />
              检查峰值
            </>
          )}
        </button>
      </div>
      {error && (
        <p role="alert" className="mix-error">
          {error}
        </p>
      )}
      {long && <p className="mix-hint">请用 I 和 O 标记不超过 60 秒的选段。</p>}
      {reading && <Reading report={reading} />}
    </div>
  );
}
