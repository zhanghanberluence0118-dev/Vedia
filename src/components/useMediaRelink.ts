import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage, isTauriEnv, probePaths } from "../lib/api";
import { offlineIds } from "../lib/projectMedia";
import { reviewLocalFiles, verifyLocalFiles, type StagedLinks } from "../lib/browserRelink";
import {
  matchLinks,
  replacementFor,
  replacementIssue,
  sameMedia,
  type LinkRow,
  type Usage,
} from "../lib/mediaManager";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Project } from "../types/vedia";
import { useMediaTask } from "./MediaPanel";
const missingIds = (project: Project) => invoke<string[]>("missing_assets", { project });

export function useMediaRelink(
  project: Project,
  index: ReadonlyMap<string, Usage[]>,
  close: () => void,
) {
  const desktop = isTauriEnv();
  const [missing, setMissing] = useState<Set<string> | null>(null);
  const [preview, setPreview] = useState<LinkRow[] | null>(null);
  const staged = useRef<StagedLinks>();
  const reviewProject = useRef<Project>();
  const discard = () => {
    staged.current?.release();
    staged.current = undefined;
    reviewProject.current = undefined;
  };
  useLayoutEffect(() => discard, []);
  const { busy, run, status, setError } = useMediaTask();
  const refresh = () =>
    run("检查本地文件…", async (active) => {
      const ids = desktop ? await missingIds(project) : offlineIds(project);
      if (active()) setMissing(new Set(ids));
    });
  useEffect(() => {
    if (desktop) {
      setMissing(null);
      void refresh();
    } else setMissing(new Set(offlineIds(project)));
  }, [project, desktop]);
  const stage = (only?: Asset) =>
    run(only ? "选择重连文件…" : "查找离线素材…", async (active, report, signal) => {
      discard();
      reviewProject.current = project;
      if (!desktop) {
        const draft = await reviewLocalFiles(
          project,
          missing ?? new Set(),
          index,
          only,
          signal,
          report,
        );
        if (!draft) return;
        if (!active() || useWorkbenchStore.getState().project !== project) {
          draft.release();
          if (active()) throw Error("工程已变化，请重新打开素材管理。");
          return;
        }
        staged.current = draft;
        setPreview(draft.rows);
        return;
      }
      let rows: LinkRow[];
      if (only) {
        const path = await open({ multiple: false, title: "重新指定 " + only.file_name });
        if (!active() || !path || typeof path !== "string") return;
        rows = [{ original: only, path, selected: false }];
      } else {
        if (!missing?.size) return;
        const folder = await open({
          directory: true,
          multiple: false,
          title: "选择包含离线素材的目录",
        });
        if (!active() || !folder || typeof folder !== "string") return;
        report("正在查找同名文件…");
        const names = [
          ...new Set(project.assets.filter((a) => missing.has(a.id)).map((a) => a.file_name)),
        ];
        const paths = await invoke<string[]>("find_relink_files", { folder, names });
        if (!active()) return;
        rows = matchLinks(project, missing, paths);
      }
      const probed = new Map<string, Asset>();
      for (const [i, row] of rows.entries()) {
        if (!active()) return;
        if (row.issue || !row.path) continue;
        report("核对素材 " + (i + 1) + " / " + rows.length + " · " + row.original.file_name);
        try {
          const a = probed.get(row.path) ?? (await probePaths([row.path]))[0];
          if (!a || a.source_path !== row.path) throw Error("无法确认候选路径");
          probed.set(row.path, a);
          row.candidate = replacementFor(row.original, a);
          row.issue = replacementIssue(row.original, row.candidate, index.get(row.original.id) ?? []);
          row.selected = !row.issue;
        } catch (e) {
          row.issue = errorMessage(e);
        }
      }
      if (!active()) return;
      if (useWorkbenchStore.getState().project !== project)
        throw Error("工程已变化，请重新打开素材管理。");
      setPreview(rows);
    });
  const selectedRows = preview?.filter((row) => row.candidate && !row.issue && row.selected) ?? [];
  const apply = () =>
    run("正在重新核对候选文件…", async (active, report, signal) => {
      if (!selectedRows.length) return;
      if (reviewProject.current !== project) throw Error("工程已变化，请重新打开素材管理。");
      const replacements = selectedRows.map((row) => row.candidate!);
      if (!desktop) await verifyLocalFiles(replacements, signal);
      else {
        const ids = await missingIds({ ...project, assets: replacements });
        if (!active()) return;
        if (ids.length) throw Error("候选文件已丢失，整批未修改。请返回后重新扫描。");
        const fresh = new Map<string, Asset>();
        for (const [i, asset] of replacements.entries()) {
          if (!active()) return;
          report("最终检查 " + (i + 1) + " / " + replacements.length + " · " + asset.file_name);
          const path = asset.source_path;
          const candidate = fresh.get(path) ?? (await probePaths([path]))[0];
          if (!candidate || !sameMedia(asset, replacementFor(asset, candidate)))
            throw Error("候选素材已发生变化，整批未修改。请重新扫描。");
          fresh.set(path, candidate);
        }
      }
      if (!active()) return;
      const state = useWorkbenchStore.getState();
      if (state.project !== project) throw Error("工程已变化，请重新打开素材管理。");
      state.relinkAssets(replacements);
      staged.current?.release(replacements);
      staged.current = undefined;
      state.showToast("success", "已重连 " + replacements.length + " 项素材，可一次撤销");
      close();
    });

  function backToList() {
    setError("");
    discard();
    setPreview(null);
  }
  return {
    preview,
    setPreview,
    apply,
    backToList,
    refresh,
    stage,
    missing,
    desktop,
    busy,
    status,
    setError,
  };
}
