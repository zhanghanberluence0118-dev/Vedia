import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { AssembledShot } from "../types/vedia";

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
export function Filmstrip({ shot }: { shot: AssembledShot }) {
  const path = shot.picture_asset?.source_path;
  const startUs = shot.picture_take?.trim_in_us,
    endUs = shot.picture_take?.trim_out_us;
  const key = JSON.stringify([shot.picture_asset?.id, path, startUs, endUs]);
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null);
  useEffect(() => {
    if (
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
  }, [key, path, startUs, endUs]);
  if (!preview || preview.key !== key) return null;
  return (
    <div className="absolute inset-0 bg-black pointer-events-none">
      <img
        data-filmstrip=""
        className="absolute inset-0 w-full h-full opacity-65"
        alt=""
        src={preview.url}
        draggable={false}
      />
      <div className="absolute inset-0 bg-gradient-to-r from-black/65 via-transparent to-transparent" />
    </div>
  );
}
