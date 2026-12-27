import { useMemo, useState } from "react";
import { FolderOpen, FolderTree } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { probePaths, isTauriEnv } from "../lib/api";
import { basename, kinds, sameMedia } from "../lib/mediaManager";
import {
  conflicts,
  destinations,
  importList,
  included,
  prepareImports,
  slotOf,
  suggestFolders,
  type ShotFolder,
  type FolderScan,
  type ShotAsset,
} from "../lib/folderImport";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { action, field, MediaPanel, primary, useMediaTask, type MediaPanelProps } from "./MediaPanel";
import type { Asset } from "../types/vedia";

const PAGE = 20;

export function FolderImport(props: MediaPanelProps) {
  const project = useWorkbenchStore((s) => s.project);
  const episode = project.episodes.find((ep) => ep.id === project.active_episode_id);
  const [root, setRoot] = useState("");
  const [loose, setLoose] = useState(0);
  const [rows, setRows] = useState<ShotFolder[]>([]);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState<{ batch: ShotAsset[]; skipped: number } | null>(null);
  const { busy, status, run, setError } = useMediaTask();
  const options = useMemo(() => destinations(project), [project]);
  const targets = useMemo(() => new Map(options.map((o) => [o.id, o.label])), [options]);
  const selected = rows.filter((r) => r.enabled);
  const repeated = conflicts(rows);
  const term = query.trim().toLowerCase();
  const found = rows.filter(
    (r) =>
      !term ||
      r.name.toLowerCase().includes(term) ||
      targets.get(r.shotId)?.toLowerCase().includes(term),
  );
  const current = Math.min(page, Math.max(0, Math.ceil(found.length / PAGE) - 1));
  const canPreview =
    selected.length > 0 && !repeated.size && selected.every((r) => r.shotId && included(r).length);
  const patch = (row: ShotFolder, changes: Partial<ShotFolder>) => {
    setRows(rows.map((r) => (r === row ? { ...r, ...changes } : r)));
    setError("");
  };
  const scan = () =>
    run("选择镜头父目录…", async (active, report) => {
      const folder = await open({
        directory: true,
        multiple: false,
        title: "选择包含各镜头子文件夹的父目录",
      });
      if (!folder || typeof folder !== "string" || !active()) return;
      report("正在读取镜头目录…");
      const scan = await invoke<FolderScan>("list_shot_folders", { folder });
      if (!active()) return;
      setRows(suggestFolders(project, scan));
      setRoot(folder);
      setLoose(scan.loose);
      setQuery("");
      setPage(0);
    });
  const preflight = () =>
    run("准备核对素材…", async (active, report) => {
      const { jobs, skipped } = importList(project, rows);
      const assets: Asset[] = [];
      for (let i = 0; i < jobs.length; i += 8) {
        if (!active()) return;
        const chunk = jobs.slice(i, i + 8);
        report(
          "读取媒体参数 " +
            (i + 1) +
            "–" +
            (i + chunk.length) +
            " / " +
            jobs.length +
            " · " +
            basename(chunk[0].path),
        );
        assets.push(...(await probePaths(chunk.map((j) => j.path))));
      }
      if (!active()) return;
      setPreview({ batch: prepareImports(project, jobs, assets), skipped });
    });
  const apply = () =>
    run("重新检查素材状态…", async (active, report) => {
      if (!preview) return;
      const assets = preview.batch.map((b) => b.asset);
      const missing = await invoke<string[]>("missing_assets", { project: { ...project, assets } });
      if (!active()) return;
      if (missing.length) throw Error("文件已丢失，整批未修改。请返回并重新扫描。");
      for (let i = 0; i < assets.length; i += 8) {
        if (!active()) return;
        const chunk = assets.slice(i, i + 8);
        report("最终核对 " + (i + 1) + "–" + (i + chunk.length) + " / " + assets.length);
        const fresh = await probePaths(chunk.map((a) => a.source_path));
        if (fresh.length !== chunk.length || fresh.some((a, j) => !sameMedia(a, chunk[j])))
          throw Error("素材参数已变化，整批未修改。请重新预检。");
      }
      if (!active()) return;
      const state = useWorkbenchStore.getState();
      if (state.project !== project) throw Error("工程已变化，请重新打开批量导入。");
      state.importShotAssets(preview.batch);
      state.showToast("success", "已添加 " + preview.batch.length + " 个候选版本，可一次撤销");
      props.close();
    });

  return (
    <MediaPanel
      {...props}
      title="按镜头目录导入"
      description={
        (episode?.title ?? "当前集") +
        " · 每个一级子目录对应一个镜头，包含其下所有轮次。视频和图片作为画面，音频作为配音。"
      }
    >
      {status}
      {preview ? (
        <div className="min-h-0 flex flex-col">
          <div className="px-5 py-4">
            <h3 className="font-medium text-sm">
              导入预检 · {new Set(preview.batch.map((b) => b.shotId)).size} 个镜头 ·{" "}
              {preview.batch.length} 个版本
            </h3>
            <p className="text-slate-400 mt-2">
              已跳过 {preview.skipped}{" "}
              个重复文件。已有版本和当前选用保持不变，空版本池选用排序后的首个文件。导入只关联原片路径。
            </p>
          </div>
          <div className="overflow-auto border-y bg-surface-950">
            {preview.batch.map(({ shotId, asset, reused, slot }, i) => (
              <div
                key={i}
                className="px-5 py-3 border-b grid gap-3 grid-cols-[2fr_3fr_90px] items-center"
              >
                <p className="break-words text-indigo-200">{targets.get(shotId)}</p>
                <div className="min-w-0">
                  <p className="break-all">
                    {slot === "picture" ? "画面" : "配音"} · {asset.file_name}{" "}
                    {reused && <span className="text-emerald-300">复用素材</span>}
                  </p>
                  <p className="mt-1 text-slate-400 break-all">{asset.source_path}</p>
                </div>
                <div className="text-right text-slate-400">
                  {kinds[asset.kind]}
                  <p className="mt-1 tabular-nums">{formatTimecode(asset.duration_us)}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 px-5 py-3">
            <button
              className={action}
              disabled={!!busy}
              onClick={() => {
                setError("");
                setPreview(null);
              }}
            >
              调整映射
            </button>
            <button className={primary} disabled={!!busy} onClick={apply}>
              确认导入 {preview.batch.length} 个版本
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="p-5 flex gap-4 items-center">
            <button onClick={scan} disabled={!!busy || !isTauriEnv()} className={primary}>
              <FolderOpen size={14} />
              {root ? "更换目录" : "选择镜头目录"}
            </button>
            {root ? (
              <div className="flex-1 min-w-0">
                <p className="truncate select-text" title={root}>
                  {root}
                </p>
                <p className="text-slate-400 mt-1">
                  {rows.length} 个子目录 · 父目录散放的 {loose} 个文件已跳过
                </p>
              </div>
            ) : (
              <span className="text-slate-400">
                {isTauriEnv()
                  ? "先在当前集建好分镜，再选择存放各镜头文件夹的父目录。"
                  : "目录读取功能需要桌面版。"}
              </span>
            )}
            {!!rows.length && (
              <input
                className={field + " w-44"}
                aria-label="筛选镜头文件夹"
                placeholder="文件夹或目标镜头"
                value={query}
                onChange={(e) => {
                  setPage(0);
                  setQuery(e.target.value);
                }}
              />
            )}
          </div>
          {!rows.length ? (
            <div className="mx-5 mb-5 py-8 px-8 rounded-lg bg-surface-950 grid gap-5 grid-cols-2">
              <div>
                <h3 className="mb-3 text-indigo-200 text-sm flex gap-2 items-center">
                  <FolderTree size={16} />
                  {root ? "未找到可导入的子目录" : "目录示例"}
                </h3>
                <div className="font-mono text-slate-300 leading-6">
                  第一集/
                  <br /> ├─ S01-01/
                  <br /> │　 ├─ v1.mp4
                  <br /> │　 ├─ v2.mp4
                  <br /> │　 └─ 台词.wav
                  <br /> └─ 雨夜回头/
                  <br /> 　　└─ 新一轮/v3.mov
                </div>
              </div>
              <div className="text-slate-300 leading-6">
                <h3 className="text-slate-200 text-sm mb-2">匹配规则</h3>
                <p>「S01-01」对应第 1 场第 1 镜。目录名与镜头标题完全一致时，也会建议对应镜头。</p>
                <p className="mt-3">
                  遇到重复标题或编号冲突，请手动选择。预检前需勾选要导入的目录，可展开逐个排除文件。
                </p>
              </div>
            </div>
          ) : (
            <>
              <div className="flex gap-3 items-center px-5 py-2 border-t">
                <button
                  className={action}
                  disabled={!!busy}
                  onClick={() =>
                    setRows(
                      rows.map((r) => (found.includes(r) && r.shotId ? { ...r, enabled: true } : r)),
                    )
                  }
                >
                  勾选筛选结果中的已匹配项
                </button>
                <button
                  className={action}
                  disabled={!!busy}
                  onClick={() => setRows(rows.map((r) => ({ ...r, enabled: false })))}
                >
                  取消全选
                </button>
                <span className="text-slate-400 ml-auto">{found.length} 项</span>
                {found.length > PAGE && (
                  <>
                    <button disabled={!current} onClick={() => setPage(current - 1)}>
                      上一页
                    </button>
                    {current + 1} / {Math.ceil(found.length / PAGE)}
                    <button
                      disabled={(current + 1) * PAGE >= found.length}
                      onClick={() => setPage(current + 1)}
                    >
                      下一页
                    </button>
                  </>
                )}
              </div>
              <fieldset
                disabled={!!busy}
                className="min-h-0 min-w-0 bg-surface-950 overflow-auto border-y h-[min(45vh,440px)]"
              >
                {!found.length && (
                  <p className="text-center p-5 text-slate-400">没有符合条件的文件夹。</p>
                )}
                {found.slice(current * PAGE, (current + 1) * PAGE).map((row) => {
                  const clash = row.enabled && repeated.has(row.shotId);
                  return (
                    <div
                      key={row.name}
                      className="grid grid-cols-[16px_1fr_45%] gap-3 px-5 py-3 border-b items-start"
                    >
                      <input
                        type="checkbox"
                        className="mt-1 accent-indigo-500"
                        checked={row.enabled}
                        onChange={() => patch(row, { enabled: !row.enabled })}
                        aria-label={"导入目录 " + row.name}
                      />
                      <details className="min-w-0">
                        <summary className="cursor-pointer break-all leading-5">
                          {row.name}{" "}
                          <span className="text-slate-400 ml-2">
                            {included(row).length} / {row.paths.length} 个文件
                          </span>
                        </summary>
                        <div className="mt-2 space-y-2">
                          {row.paths.map((path) => (
                            <label key={path} className="flex items-start gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={!row.excluded.includes(path)}
                                className="accent-indigo-500"
                                onChange={() =>
                                  patch(row, {
                                    excluded: row.excluded.includes(path)
                                      ? row.excluded.filter((p) => p !== path)
                                      : [...row.excluded, path],
                                  })
                                }
                              />
                              <span className="text-slate-400 shrink-0">
                                {slotOf(path) === "voice" ? "配音" : "画面"}
                              </span>
                              <span className="break-all" title={path}>
                                {path.slice(root.length + row.name.length + 2) || basename(path)}
                              </span>
                            </label>
                          ))}
                        </div>
                      </details>
                      <div className="min-w-0">
                        <select
                          aria-label={"目标镜头 " + row.name}
                          className={field + " w-full"}
                          value={row.shotId}
                          onChange={(e) => patch(row, { shotId: e.target.value, reason: "手动指定" })}
                        >
                          <option value="">选择目标镜头</option>
                          {options.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                        <p
                          className={
                            "mt-1 " + (clash || !row.shotId ? "text-amber-300" : "text-slate-400")
                          }
                        >
                          {clash ? "多个目录指向同一镜头" : row.reason}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </fieldset>
              <div className="flex gap-3 items-center px-5 py-3">
                <span className="text-slate-400 flex-1">
                  已勾选 {selected.length} 个目录 ·{" "}
                  {selected.reduce((n, r) => n + included(r).length, 0)} 个文件
                </span>
                {!!selected.length && !canPreview && (
                  <span className="text-amber-300">请为每个所选目录指定不同的镜头并选择文件</span>
                )}
                <button className={primary} disabled={!!busy || !canPreview} onClick={preflight}>
                  预检导入
                </button>
              </div>
            </>
          )}
        </>
      )}
    </MediaPanel>
  );
}
