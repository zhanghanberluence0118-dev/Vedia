import { invoke } from "@tauri-apps/api/core";
import { memo, useEffect, useState } from "react";
import { isTauriEnv } from "../lib/api";
import { sampleSheet } from "../lib/sampleMedia";
import type { AssembledShot } from "../types/vedia";
import type { TimelineDrag } from "./useTimelineDrag";

type Task = { path: string; startUs: number; endUs: number; listeners: Set<(value: Blob) => void> };
// One decoded sheet at a time. The LRU retains compressed bytes rather than
// unbounded bitmap or object URL allocations across a long edit.
const cache = new Map<string, Blob>();
const queue = new Map<string, Task>();
let running = false;
async function drain() {
  if (running) return;
  running = true;
  try {
    for (const [key, task] of queue) {
      if (task.listeners.size) {
        try {
          const { path, startUs, endUs } = task;
          const bytes = await invoke<ArrayBuffer>("preview_sheet", { path, startUs, endUs });
          if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength) continue;
          const image = new Blob([bytes], { type: "image/jpeg" });
          cache.set(key, image);
          if (cache.size > 48) cache.delete(cache.keys().next().value!);
          for (const show of task.listeners) show(image);
        } catch {
          /* A still thumbnail remains available when the optional decoder fails. */
        } finally {
          queue.delete(key);
        }
      } else queue.delete(key);
    }
  } finally {
    running = false;
  }
}

interface StripProps {
  shot: AssembledShot;
  trim?: Extract<TimelineDrag, { kind: "trim" }>;
  width: number;
  height: number;
  from: number;
  to: number;
}

export const Filmstrip = memo(function Filmstrip({ shot, width, height, from, to, trim }: StripProps) {
  const sample = sampleSheet(shot.picture_asset);
  const path = shot.picture_asset?.source_path;
  const startUs = shot.picture_take?.trim_in_us,
    endUs = shot.picture_take?.trim_out_us;
  const key = JSON.stringify([shot.picture_asset?.id, path, startUs, endUs]);
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    if (
      sample ||
      !isTauriEnv() ||
      !path ||
      startUs == null ||
      endUs == null ||
      endUs - startUs > 60_000_000 ||
      endUs - startUs < 100000
    )
      return;
    let url: string | undefined;
    const show = (value: Blob) => {
      url = URL.createObjectURL(value);
      setPreview({ key, url });
    };
    const timer = window.setTimeout(() => {
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cache.set(key, hit);
        show(hit);
        return;
      }
      const task = queue.get(key) ?? {
        path,
        startUs,
        endUs,
        listeners: new Set<(value: Blob) => void>(),
      };
      task.listeners.add(show);
      queue.set(key, task);
      void drain();
    }, 120);
    return () => {
      window.clearTimeout(timer);
      queue.get(key)?.listeners.delete(show);
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, path, startUs, endUs, sample]);

  const sheet = sample ?? (preview?.key === key ? preview.url : null);
  if (!sheet || startUs == null || endUs == null || !shot.picture_asset) return null;
  // Bundled sheets cover the original source. A desktop sheet only covers the
  // requested trim. Re-sample both by cell centre without stretching faces.
  const count = Math.max(1, Math.round(width / Math.max(48, (height * 16) / 9)));
  const start = trim?.edge === "trim_in_us" ? trim.change.value : startUs;
  const end = trim?.edge === "trim_out_us" ? trim.change.value : endUs;
  const cell = width / count;
  const first = Math.max(0, Math.floor(from / cell));
  const last = Math.min(count, Math.ceil(to / cell));
  const frames = [];
  for (let i = first; i < last; i++) {
    const u = (i + 0.5) / count;
    const fraction = sample ? (start + u * (end - start)) / shot.picture_asset.duration_us : u;
    const index = Math.min(7, Math.max(0, Math.floor(8 * fraction)));
    frames.push(
      <span className="vtl-film-cell" key={i} style={{ left: i * cell, width: cell + 0.5 }}>
        <span
          className="vtl-film-image"
          data-sample={index}
          style={{
            backgroundImage: "url(" + JSON.stringify(sheet) + ")",
            backgroundPosition: (index * 100) / 7 + "% center",
          }}
        />
      </span>,
    );
  }
  return (
    <span data-filmstrip="" aria-hidden>
      {frames}
    </span>
  );
});
