import type { Asset, Project } from "../types/vedia";
import {
  browserMediaAccept,
  getBrowserBlob,
  registerBrowserBlob,
  releaseBrowserBlobs,
} from "./browserMedia";
import { chooseLocalFiles } from "./localFile";
import { matchLinks, replacementFor, replacementIssue, type LinkRow, type Usage } from "./mediaManager";

type Index = ReadonlyMap<string, Usage[]>;

export interface StagedLinks {
  project: Project;
  rows: LinkRow[];
  release: (adopted?: readonly Asset[]) => void;
}

export async function reviewLocalFiles(
  project: Project,
  missing: Set<string>,
  index: Index,
  only: Asset | undefined,
  signal: AbortSignal,
  report: (message: string) => void,
): Promise<StagedLinks | undefined> {
  const files = await chooseLocalFiles(browserMediaAccept(only?.kind), !only, signal);
  if (!files.length || signal.aborted) return;
  const reserve = new Set<string>();
  function register(blob: Blob) {
    if (signal.aborted) throw new DOMException("已取消", "AbortError");
    const url = registerBrowserBlob(blob);
    reserve.add(url);
    return url;
  }
  function release(adopted: readonly Asset[] = []) {
    for (const a of adopted) {
      reserve.delete(a.source_path);
      if (a.thumbnail_path) reserve.delete(a.thumbnail_path);
    }
    releaseBrowserBlobs(reserve);
    reserve.clear();
  }
  let ready = false;
  try {
    // Assign a different temporary key even to two identical basenames.
    // Never guess which of two matches represents the old source.
    const keys = files.map((file, i) => i + "/" + file.name);
    const lookup = new Map(keys.map((key, i) => [key, files[i]]));
    const rows: LinkRow[] = only
      ? [{ original: only, path: keys[0], selected: false }]
      : matchLinks(project, missing, keys);
    const { probeBrowserAsset } = await import("./browserMediaProbe");
    const probed = new Map<File, Asset>();
    for (const [i, row] of rows.entries()) {
      if (signal.aborted) return;
      const file = row.path && lookup.get(row.path);
      row.path = file ? file.name : undefined;
      if (!file || row.issue) continue;
      if (!only && file.name !== row.original.file_name) {
        row.issue = "文件名不一致，请逐项指定";
        continue;
      }
      report("核对素材 " + (i + 1) + " / " + rows.length + " · " + file.name);
      try {
        const source =
          probed.get(file) ??
          (await probeBrowserAsset(file, row.original.kind, register, signal, (percent) => {
            if (!signal.aborted) report("正在生成兼容预览 · " + percent + "% · " + file.name);
          }));
        probed.set(file, source);
        const candidate = replacementFor(row.original, source);
        row.issue = replacementIssue(row.original, candidate, index.get(row.original.id) ?? []);
        row.candidate = candidate;
        row.selected = !row.issue;
      } catch (err) {
        if (signal.aborted) return;
        row.issue = err instanceof Error ? err.message : "无法读取此文件";
      }
    }
    if (signal.aborted) return;
    ready = true;
    return { project, rows, release };
  } finally {
    if (!ready) release();
  }
}

export async function verifyLocalFiles(replacements: Asset[], signal: AbortSignal) {
  const checked = new Set<string>();
  for (const a of replacements) {
    if (signal.aborted) return;
    if (checked.has(a.source_path)) continue;
    const blob = getBrowserBlob(a.source_path);
    // Browser File snapshots fail subsequent reads if their backing file
    // was deleted or replaced while the confirmation was on screen.
    try {
      if (!blob?.size || !(await blob.slice(-1).arrayBuffer()).byteLength) throw Error();
    } catch {
      throw Error("「" + a.file_name + "」已无法读取，请重新选择。整批素材未改动。");
    }
    checked.add(a.source_path);
  }
}
