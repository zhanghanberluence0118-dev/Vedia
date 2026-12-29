import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { Film, ImageIcon, Link2, Music, RefreshCw, Search } from "lucide-react";
import { errorMessage, isTauriEnv, probePaths } from "../lib/api";
import { offlineIds } from "../lib/projectMedia";
import { reviewLocalFiles, verifyLocalFiles, type StagedLinks } from "../lib/browserRelink";
import { formatTimecode } from "../lib/time";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import {
  kinds,
  matchLinks,
  mediaIndex,
  replacementFor,
  replacementIssue,
  sameMedia,
  type LinkRow,
  type Usage,
} from "../lib/mediaManager";
import { action, field, MediaPanel, primary, useMediaTask, type MediaPanelProps } from "./MediaPanel";
import type { Asset, Project } from "../types/vedia";

const icons = { video: Film, audio: Music, image: ImageIcon };
const dimensions = (a: Asset) =>
  [
    kinds[a.kind],
    a.width && a.height ? a.width + " × " + a.height : null,
    formatTimecode(a.duration_us),
  ]
    .filter(Boolean)
    .join(" · ");
const missingIds = (project: Project) => invoke<string[]>("missing_assets", { project });
const PAGE = 100;

export function MediaManager(props: MediaPanelProps) {
  const project = useWorkbenchStore((s) => s.project);
  const desktop = isTauriEnv();
  const [missing, setMissing] = useState<Set<string> | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState("");
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState<LinkRow[] | null>(null);
  const staged = useRef<StagedLinks>();
  const reviewProject = useRef<Project>();
  const discard = () => {
    staged.current?.release();
    staged.current = undefined;
    reviewProject.current = undefined;
  };
  useEffect(() => discard, []);
  const { busy, run, status, setError } = useMediaTask();
  const list = useRef<HTMLDivElement>(null);
  const index = useMemo(() => mediaIndex(project), [project]);
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    return project.assets.filter((a) => {
      const usage = index.get(a.id) ?? [];
      if (filter === "offline" && !missing?.has(a.id)) return false;
      if (filter === "unused" && usage.length) return false;
      if (filter === "live" && !usage.some((u) => !u.cut && u.active)) return false;
      if (["video", "image", "audio"].includes(filter) && filter !== a.kind) return false;
      return (
        !term ||
        [a.file_name, a.source_path, ...usage.map((u) => u.label + " " + u.detail)].some((s) =>
          s.toLowerCase().includes(term),
        )
      );
    });
  }, [project, index, filter, query, missing]);
  const currentPage = Math.max(0, Math.min(page, Math.ceil(matches.length / PAGE) - 1));
  const visible = matches.slice(currentPage * PAGE, (currentPage + 1) * PAGE);
  const asset = visible.find((a) => a.id === selected) ?? visible[0];
  const usage = asset ? (index.get(asset.id) ?? []) : [];
  const refresh = () =>
    run("检查本地文件…", async (active) => {
      setMissing(null);
      const ids = desktop ? await missingIds(project) : offlineIds(project);
      if (active()) setMissing(new Set(ids));
    });
  useEffect(() => {
    if (desktop) void refresh();
    else setMissing(new Set(offlineIds(project)));
  }, [project, desktop]);
  const jump = (use: Usage) => {
    if (use.cut) return;
    const s = useWorkbenchStore.getState();
    s.setIsPlaying(false);
    s.selectEpisode(use.episode);
    if (use.shot) s.selectShot(use.shot);
    else if (use.onset != null) {
      const time = use.onset;
      const shots = assembleEpisode(useWorkbenchStore.getState().project);
      const end = shots.reduce((sum, item) => sum + item.duration_us, 0);
      const shot =
        shots.find((item) => item.timeline_start_us + item.duration_us > time) ??
        shots[shots.length - 1];
      if (shot) s.selectShot(shot.shot_id, false);
      s.setPlayheadUs(Math.min(time, end));
    }
    props.close();
  };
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
      if (active()) setPreview(rows);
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
      props.close();
    });

  return (
    <MediaPanel
      {...props}
      title="素材管理"
      description="查看全工程的素材引用。重连会同步更新所有分集、候选版本、配乐和已保存的剪辑方案。"
    >
      {status}
      {preview ? (
        <div className="min-h-0 flex flex-col">
          <div className="flex justify-between items-center gap-2 px-5 py-3">
            <h3 className="text-sm font-medium">
              重连预检 · 已选 {selectedRows.length} / {preview.length}
            </h3>
            <button
              className={action}
              disabled={!!busy}
              onClick={() =>
                setPreview(preview.map((r) => ({ ...r, selected: !r.issue && !selectedRows.length })))
              }
            >
              {selectedRows.length ? "取消全选" : "选择可用项"}
            </button>
          </div>
          <p className="text-slate-400 px-5 pb-3">
            请确认同名文件的实际内容。重连保留原裁剪和评分，文件内容和画幅可能不同。
          </p>
          <div className="overflow-auto border-y bg-surface-950">
            {preview.map((row) => (
              <label
                key={row.original.id}
                className="flex gap-3 items-start px-5 py-3 border-b hover:bg-surface-800"
              >
                <input
                  className="mt-1 accent-indigo-500"
                  type="checkbox"
                  aria-label={"重连 " + row.original.file_name}
                  checked={row.selected}
                  disabled={!!busy || !!row.issue}
                  onChange={() =>
                    setPreview(
                      preview.map((item) =>
                        item === row ? { ...row, selected: !row.selected } : item,
                      ),
                    )
                  }
                />
                <div className="min-w-0 flex-1">
                  <div className="font-medium break-all">
                    {row.original.file_name}{" "}
                    <span className="text-slate-400 ml-1">{dimensions(row.original)}</span>
                  </div>
                  <div className="mt-1 text-slate-400 break-all">
                    原片 · {desktop ? row.original.source_path : row.original.file_name}
                  </div>
                  {row.path && (
                    <div className="mt-1 text-indigo-200 break-all">
                      候选 · {row.path} {row.candidate && " · " + dimensions(row.candidate)}
                    </div>
                  )}
                  {row.issue && <div className="text-amber-300 mt-1">{row.issue}</div>}
                </div>
              </label>
            ))}
          </div>
          <div className="flex justify-end gap-2 p-4">
            <button
              disabled={!!busy}
              onClick={() => {
                setError("");
                discard();
                setPreview(null);
              }}
              className={action}
            >
              返回素材列表
            </button>
            <button disabled={!!busy || !selectedRows.length} className={primary} onClick={apply}>
              确认重连 {selectedRows.length} 项
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap px-5 py-3 gap-2 items-center">
            <div className="relative flex-1 min-w-[180px]">
              <Search size={14} className="absolute left-2 top-2.5 text-slate-500" />
              <input
                aria-label="搜索素材"
                className={field + " w-full pl-7"}
                placeholder="文件名、路径、镜头或方案"
                value={query}
                onChange={(e) => {
                  setPage(0);
                  setQuery(e.target.value);
                }}
              />
            </div>
            <select
              aria-label="筛选素材"
              className={field}
              value={filter}
              onChange={(e) => {
                setPage(0);
                setFilter(e.target.value);
              }}
            >
              <option value="all">全部素材 · {project.assets.length}</option>
              <option value="offline" disabled={!missing}>
                离线 · {missing?.size ?? "未检查"}
              </option>
              <option value="live">当前选用</option>
              <option value="unused">未引用</option>
              {Object.entries(kinds).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <button onClick={refresh} disabled={!!busy} className={action}>
              <RefreshCw size={13} />
              检查离线
            </button>
            <button onClick={() => stage()} disabled={!!busy || !missing?.size} className={primary}>
              <Link2 size={14} />
              批量重连
            </button>
          </div>
          <div className="grid grid-cols-[46%_54%] min-h-0 h-[min(52vh,465px)] border-y">
            <div
              className="bg-surface-950 border-r overflow-auto"
              ref={list}
              role="listbox"
              aria-label="素材列表"
              onKeyDown={(e) => {
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
                e.preventDefault();
                const idx = matches.indexOf(asset);
                const n =
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? matches.length - 1
                      : idx + (e.key === "ArrowDown" ? 1 : -1);
                if (!matches[n]) return;
                setPage(Math.floor(n / PAGE));
                setSelected(matches[n].id);
                requestAnimationFrame(() =>
                  list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus(),
                );
              }}
            >
              {!visible.length && (
                <p className="p-8 text-center text-slate-400">
                  {project.assets.length ? "没有符合条件的素材" : "导入画面或音频后会在这里显示"}
                </p>
              )}
              {visible.map((a) => {
                const Icon = icons[a.kind];
                const offline = missing?.has(a.id);
                return (
                  <button
                    key={a.id}
                    className={
                      "text-left w-full p-3 border-b flex items-center gap-3 " +
                      (asset === a ? "bg-indigo-500/20" : "hover:bg-surface-800")
                    }
                    role="option"
                    title={a.source_path}
                    aria-selected={asset === a}
                    tabIndex={asset === a ? 0 : -1}
                    onClick={() => setSelected(a.id)}
                  >
                    <Icon size={16} className={offline ? "text-amber-300" : "text-slate-400"} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{a.file_name}</div>
                      <div className="truncate mt-1 text-slate-500">{dimensions(a)}</div>
                    </div>
                    <div className={offline ? "text-amber-300" : "text-slate-400"}>
                      {offline ? "离线" : (index.get(a.id)?.length ?? 0) + " 处"}
                    </div>
                  </button>
                );
              })}
            </div>
            {asset ? (
              <div className="overflow-auto p-4">
                <div className="flex gap-2 items-start">
                  <h3 className="flex-1 text-sm font-medium break-all">{asset.file_name}</h3>
                  <button disabled={!!busy} className={action} onClick={() => stage(asset)}>
                    重新指定
                  </button>
                </div>
                <p className="my-1 text-slate-400">
                  {dimensions(asset)} ·{" "}
                  {missing ? (missing.has(asset.id) ? "离线" : "在线") : "尚未检查"}
                </p>
                <p className="bg-surface-950 p-2 rounded text-slate-300 select-text break-all mb-4 leading-relaxed">
                  {desktop
                    ? asset.source_path
                    : missing?.has(asset.id)
                      ? "未连接原件，所有剪点已保留。"
                      : "已连接到本地文件。保存工程包可保留原件。"}
                </p>
                <h4 className="font-medium text-slate-200 mb-2">引用位置 · {usage.length}</h4>
                {!usage.length && <p className="text-slate-400">所有分集和方案均未引用。</p>}
                {usage.map((use, i) => (
                  <div key={i} className="flex gap-2 items-center border-t py-2">
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-slate-400">{use.label}</p>
                      <p className="mt-1 break-all">
                        {use.detail} · {use.active ? "选用" : use.shot ? "候选" : "已静音"}
                      </p>
                    </div>
                    {use.cut ? (
                      <span className="text-slate-500">方案只读</span>
                    ) : (
                      <button className="text-indigo-300 hover:text-white" onClick={() => jump(use)}>
                        {use.shot ? "定位镜头" : "定位配乐"}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div />
            )}
          </div>
          <div className="flex gap-3 px-5 py-3 items-center text-slate-400">
            <span className="flex-1">
              {desktop
                ? "按完整文件名匹配，包括扩展名和大小写。同名冲突请逐项指定。"
                : "可同时选择多份本地文件，按完整文件名匹配。同名冲突请逐项指定。"}
            </span>
            {matches.length > PAGE && (
              <>
                <button
                  disabled={!currentPage}
                  onClick={() => {
                    setPage(currentPage - 1);
                    list.current?.scrollTo(0, 0);
                  }}
                  className={action}
                >
                  上一页
                </button>
                {currentPage + 1} / {Math.ceil(matches.length / PAGE)}
                <button
                  disabled={(currentPage + 1) * PAGE >= matches.length}
                  onClick={() => {
                    setPage(currentPage + 1);
                    list.current?.scrollTo(0, 0);
                  }}
                  className={action}
                >
                  下一页
                </button>
              </>
            )}
          </div>
        </>
      )}
    </MediaPanel>
  );
}
