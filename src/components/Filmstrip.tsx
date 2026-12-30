import { invoke } from "@tauri-apps/api/core";
import { memo, useEffect, useState } from "react";
import { isTauriEnv } from "../lib/api";
import { getBrowserPreview } from "../lib/browserMedia";
import { sampleSheet } from "../lib/sampleMedia";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import type { TimelineDrag } from "./useTimelineDrag";

type Task = {
  path: string;
  startUs: number;
  endUs: number;
  listeners: Set<(value: Blob) => void>;
  controller?: AbortController;
};
// One decoded sheet at a time. The LRU retains compressed bytes rather than
// unbounded bitmap or object URL allocations across a long edit.
const cache = new Map<string, Blob>();
const queue = new Map<string, Task>();
// CSS image caches are keyed by URL. Clips using the same compressed sheet
// share one decoded image while mounted. The LRU never keeps a URL alive.
const previews = new WeakMap<Blob, { url: string; users: number }>();
let running = false;
async function decode(task: Task) {
  const { path, startUs, endUs } = task;
  if (isTauriEnv()) {
    const bytes = await invoke<ArrayBuffer>("preview_sheet", { path, startUs, endUs });
    return bytes instanceof ArrayBuffer && bytes.byteLength
      ? new Blob([bytes], { type: "image/jpeg" })
      : null;
  }
  const controller = (task.controller = new AbortController());
  const { localFilmstrip } = await import("./localFilmstrip");
  return localFilmstrip(getBrowserPreview(path) ?? path, startUs, endUs, controller.signal);
}

async function drain() {
  if (running) return;
  running = true;
  try {
    for (const [key, task] of queue) {
      if (task.listeners.size) {
        try {
          const image = await decode(task);
          if (!image) continue;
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
  const desktop = isTauriEnv();
  // A browser blob is immutable. Several clips using the same source and
  // trim can share a sheet, even if the import created distinct asset IDs.
  const key = JSON.stringify([desktop ? shot.picture_asset?.id : null, path, startUs, endUs]);
  const [packet, setPacket] = useState<{ key: string; image: Blob } | null>(null);
  const image = packet?.key === key ? packet.image : undefined;
  const defer = useWorkbenchStore((s) => !desktop && !sample && !image && s.isPlaying);
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    if (
      sample ||
      image ||
      !path ||
      (!desktop && !path.startsWith("blob:")) ||
      startUs == null ||
      endUs == null ||
      endUs - startUs > 60_000_000 ||
      endUs - startUs < 100000
    )
      return;
    const show = (image: Blob) => setPacket({ key, image });
    if (defer && !cache.has(key)) return;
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
      const task = queue.get(key);
      task?.listeners.delete(show);
      if (task && !task.listeners.size) task.controller?.abort();
    };
  }, [key, path, startUs, endUs, sample, desktop, image, defer]);

  useEffect(() => {
    if (!image) {
      setPreview(null);
      return;
    }
    const shared = previews.get(image) ?? { url: URL.createObjectURL(image), users: 0 };
    if (!shared.users) previews.set(image, shared);
    shared.users++;
    setPreview({ key, url: shared.url });
    return () => {
      shared.users--;
      if (shared.users) return;
      previews.delete(image);
      URL.revokeObjectURL(shared.url);
    };
  }, [image, key]);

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
