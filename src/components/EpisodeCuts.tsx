import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, History, MapPin, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { compareCuts, indexCut, sameCut, type Change } from "../lib/cuts";
import { formatTimecode } from "../lib/time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import { toPlayableUrl } from "../lib/api";
import type { Asset, Episode, Take } from "../types/vedia";

const colors = { 新增: "text-emerald-300", 移除: "text-rose-300", 修改: "text-amber-200" };
const smallButton = "rounded-md bg-surface-800 hover:bg-surface-700 px-3 py-2 disabled:opacity-40";
const mainButton =
  "rounded-md bg-indigo-600 hover:bg-indigo-500 px-3 py-2 text-white disabled:opacity-40";

function Source({
  take,
  assets,
  picture,
}: {
  take?: Take;
  assets: Map<string, Asset>;
  picture: boolean;
}) {
  const asset = take && assets.get(take.asset_id);
  const thumb = picture && toPlayableUrl(asset?.thumbnail_path);
  return (
    <div className="min-w-0 flex gap-2 items-center rounded-md p-1.5 bg-surface-950/70">
      {thumb && (
        <img
          loading="lazy"
          src={thumb}
          alt=""
          className="w-16 h-12 object-contain bg-black rounded"
        />
      )}
      <span className="truncate text-slate-300" title={asset?.file_name}>
        {take ? (asset?.file_name ?? "素材未找到") : "无"}
      </span>
    </div>
  );
}

function CutChange({
  change,
  live,
  jump,
  assets,
}: {
  change: Change;
  live: boolean;
  jump: (id: string) => void;
  assets: Map<string, Asset>;
}) {
  const { type, from, to } = change;
  return (
    <article className="py-3 flex gap-3 items-start border-b border-surface-800">
      <span className={`mt-0.5 shrink-0 ${colors[type]}`}>{type}</span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-2">
          <strong className="truncate">{change.title}</strong>
          {live && to && (
            <button
              className="ml-auto shrink-0 flex gap-1 items-center text-indigo-300 hover:text-white"
              onClick={() => jump(to.shot.id)}
            >
              <MapPin size={12} />
              定位镜头
            </button>
          )}
        </div>
        {(from || to) && (
          <div className="font-mono text-slate-400 flex gap-2 items-center">
            {from ? formatTimecode(from.start) : "—"} <ArrowRight size={12} />{" "}
            {to ? formatTimecode(to.start) : "—"}
          </div>
        )}
        {(["picture", "voice"] as const).map(
          (slot) =>
            from?.[slot]?.id !== to?.[slot]?.id && (
              <div key={slot} className="grid grid-cols-[1fr_auto_1fr] gap-2 items-center">
                <Source assets={assets} take={from?.[slot]} picture={slot === "picture"} />
                <ArrowRight size={12} className="text-slate-500" />
                <Source assets={assets} take={to?.[slot]} picture={slot === "picture"} />
              </div>
            ),
        )}
        {change.details.map((line, i) => (
          <p key={i} className="whitespace-pre-wrap break-words text-slate-300 leading-relaxed">
            {line}
          </p>
        ))}
      </div>
    </article>
  );
}

export function EpisodeCuts({
  episode,
  close,
  reset,
}: {
  episode: Episode;
  close: () => void;
  reset: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sources = useWorkbenchStore((state) => state.project.assets);
  const assetMap = useMemo(() => new Map(sources.map((a) => [a.id, a])), [sources]);
  const { saveCut, renameCut, restoreCut, deleteCut, selectShot, showToast } =
    useWorkbenchStore.getState();
  const cuts = episode.cuts ?? [];
  const [baseId, setBaseId] = useState(cuts[0]?.id);
  const [targetId, setTargetId] = useState("");
  const [name, setName] = useState("");
  const [action, setAction] = useState<"rename" | "delete" | "restore" | null>(null);
  const [rename, setRename] = useState("");
  const [filter, setFilter] = useState("全部");
  const selected = cuts.find((c) => c.id === baseId) ?? cuts[0];
  const target = cuts.find((c) => c.id === targetId && c.id !== selected?.id);
  const current = useMemo(() => indexCut(episode), [episode]);
  const base = useMemo(() => (selected ? indexCut(selected) : null), [selected]);
  const right = useMemo(() => (target ? indexCut(target) : current), [target, current]);
  const changes = useMemo(() => (base ? compareCuts(base, right) : []), [base, right]);
  const unchanged = useMemo(() => selected && sameCut(episode, selected), [episode, selected]);
  const dup = (v: string, except?: string) =>
    cuts.some((c) => c.id !== except && c.name === v.trim());
  const totals = useMemo(
    () =>
      cuts.map((cut) => {
        const { duration, shots } = indexCut(cut);
        return { cut, duration, count: shots.length };
      }),
    [episode.cuts],
  );
  const visible = changes.filter((row) => filter === "全部" || row.type === filter);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function choose(id: string) {
    setBaseId(id);
    setTargetId("");
    setAction(null);
    setFilter("全部");
  }
  function apply() {
    if (!selected) return;
    if (action === "delete") {
      deleteCut(selected.id);
      choose(cuts.find((c) => c.id !== selected.id)?.id ?? "");
    } else if (action === "restore") {
      restoreCut(selected.id);
      reset();
      close();
      showToast("success", "已恢复「" + selected.name + "」，可撤销");
    } else if (action === "rename" && rename.trim() && !dup(rename, selected.id)) {
      renameCut(selected.id, rename);
      setAction(null);
    }
  }
  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        if (action) {
          e.preventDefault();
          setAction(null);
        } else close();
      }}
      aria-label="整集剪辑方案"
      className="w-[880px] h-[min(630px,90vh)] bg-surface-900 border border-surface-700 rounded-xl text-slate-100 shadow-2xl backdrop:bg-black/70 text-xs"
    >
      <div className="h-full flex flex-col">
        <div className="flex gap-3 items-center px-5 py-4 border-b border-surface-700">
          <History size={18} className="text-indigo-300" />
          <h2 className="font-semibold text-base shrink-0">整集剪辑方案</h2>
          <span className="text-slate-400 truncate">{episode.title}</span>
          <button title="关闭剪辑方案" onClick={close} className="ml-auto p-1">
            <X size={17} />
          </button>
        </div>
        <div className="flex flex-1 min-h-0">
          <div className="w-64 shrink-0 bg-surface-950/50 flex flex-col border-r border-surface-700">
            <form
              className="p-4 border-b border-surface-800 space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim() || dup(name) || action) return;
                choose(saveCut(name));
                setName("");
              }}
            >
              <div className="flex justify-between text-slate-300">
                当前剪辑
                <span className="font-mono">
                  {current.shots.length} 镜 · {formatTimecode(current.duration)}
                </span>
              </div>
              <input
                aria-label="方案名称"
                maxLength={60}
                value={name}
                placeholder="例如，导演初剪版"
                className="bg-surface-950 border border-surface-700 rounded-md p-2 w-full"
                onChange={(e) => setName(e.target.value)}
              />
              {dup(name) && <p className="text-amber-300">该方案名已存在</p>}
              <button
                className={mainButton + " w-full"}
                disabled={!name.trim() || dup(name) || !!action}
              >
                保存当前为方案
              </button>
            </form>
            <div className="px-4 pt-3 text-slate-400">本集方案 · {cuts.length}</div>
            <div className="flex-1 overflow-auto p-2 space-y-1">
              {totals.map(({ cut, duration, count }) => (
                <button
                  key={cut.id}
                  onClick={() => choose(cut.id)}
                  aria-pressed={cut.id === selected?.id}
                  className="w-full text-left rounded-lg p-2.5 border border-transparent aria-pressed:bg-indigo-500/10 aria-pressed:border-indigo-400/60 hover:bg-surface-800"
                >
                  <span className="block font-semibold text-sm truncate">{cut.name}</span>
                  <span className="block font-mono mt-1 text-slate-300">
                    {count} 镜 · {formatTimecode(duration)}
                  </span>
                  <span className="block text-slate-400 mt-1">
                    {new Date(cut.created_at).toLocaleString("zh-CN", { hour12: false })}
                  </span>
                </button>
              ))}
            </div>
            <p className="p-4 text-slate-400 leading-relaxed border-t border-surface-800">
              方案共享原素材。退出前请保存工程文件。
            </p>
          </div>
          {selected && base ? (
            <div className="flex flex-col flex-1 min-w-0 p-5 gap-3">
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4">
                <div className="min-w-0">
                  <span className="text-slate-400">对照方案</span>
                  <strong className="truncate block text-sm py-1.5" title={selected.name}>
                    {selected.name}
                  </strong>
                  <span className="text-slate-300 font-mono">
                    {base.shots.length} 镜 · {formatTimecode(base.duration)}
                  </span>
                </div>
                <ArrowRight size={18} className="text-slate-500" />
                <label className="min-w-0 text-slate-400">
                  对比目标
                  <select
                    aria-label="对比目标"
                    className="w-full block my-1 p-1 bg-surface-800 rounded text-white"
                    value={target?.id ?? ""}
                    disabled={!!action}
                    onChange={(e) => {
                      setTargetId(e.target.value);
                      setFilter("全部");
                    }}
                  >
                    <option value="">当前剪辑</option>
                    {cuts
                      .filter((c) => c.id !== selected.id)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                  <span className="text-slate-300 font-mono">
                    {right.shots.length} 镜 · {formatTimecode(right.duration)}
                  </span>
                </label>
              </div>
              <div className="flex items-center gap-2 border-b border-surface-700 pb-3">
                {["全部", "新增", "移除", "修改"].map((f) => (
                  <button
                    key={f}
                    aria-pressed={filter === f}
                    className="rounded-md px-2.5 py-1.5 text-slate-400 hover:text-white aria-pressed:text-indigo-200 aria-pressed:bg-indigo-500/20"
                    onClick={() => setFilter(f)}
                  >
                    {f} {f === "全部" ? changes.length : changes.filter((c) => c.type === f).length}
                  </button>
                ))}
              </div>
              <div
                key={selected.id + targetId + filter}
                className="flex-1 min-h-0 overflow-auto pr-1"
              >
                {visible.map((c, i) => (
                  <CutChange
                    key={i}
                    assets={assetMap}
                    change={c}
                    live={!target && !action}
                    jump={(id) => {
                      reset();
                      selectShot(id);
                      close();
                    }}
                  />
                ))}
                {!visible.length && (
                  <p className="text-slate-400 text-center py-10">
                    {changes.length ? "没有这类变化" : "两个版本的剪辑内容一致"}
                  </p>
                )}
              </div>
              {action ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    apply();
                  }}
                  className="border-t border-surface-700 pt-3 space-y-3"
                >
                  {action === "rename" ? (
                    <>
                      <input
                        autoFocus
                        value={rename}
                        aria-label="新的方案名称"
                        onChange={(e) => setRename(e.target.value)}
                        className="bg-surface-950 p-2 w-full border border-surface-700 rounded"
                        maxLength={60}
                      />
                      {dup(rename, selected.id) && <p className="text-amber-300">该方案名已存在</p>}
                    </>
                  ) : (
                    <p className="text-slate-200 leading-relaxed break-words">
                      {action === "delete"
                        ? "删除「" + selected.name + "」？当前剪辑与原素材将保留。"
                        : "将当前剪辑替换为「" +
                          selected.name +
                          "」，包括分镜、版本、配乐和批注。若当前剪辑尚无对应方案，将自动保留一份恢复前的方案。"}
                    </p>
                  )}
                  <div className="flex gap-3 justify-end">
                    <button type="button" onClick={() => setAction(null)}>
                      取消
                    </button>
                    <button
                      disabled={action === "rename" && (!rename.trim() || dup(rename, selected.id))}
                      className={action === "delete" ? "bg-rose-700 rounded px-3 py-2" : mainButton}
                    >
                      {action === "delete"
                        ? "确认删除方案"
                        : action === "restore"
                          ? "确认恢复"
                          : "保存名称"}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="border-t border-surface-700 pt-3 flex gap-2 items-center">
                  <button
                    className={smallButton + " flex items-center gap-1"}
                    onClick={() => {
                      setRename(selected.name);
                      setAction("rename");
                    }}
                  >
                    <Pencil size={12} />
                    重命名
                  </button>
                  <button
                    className="text-slate-400 hover:text-rose-300 p-2"
                    title="删除方案"
                    onClick={() => setAction("delete")}
                  >
                    <Trash2 size={14} />
                  </button>
                  <button
                    className={mainButton + " ml-auto flex items-center gap-1"}
                    disabled={unchanged}
                    onClick={() => setAction("restore")}
                  >
                    {unchanged ? (
                      <>
                        <Check size={14} />
                        与当前一致
                      </>
                    ) : (
                      <>
                        <RotateCcw size={14} />
                        恢复左侧方案
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 grid place-content-center px-16 text-center">
              <History size={36} className="mx-auto mb-4 text-indigo-300" />
              <h3 className="text-base font-semibold mb-2">保留这版剪辑，再试另一种节奏</h3>
              <p className="text-slate-400 leading-relaxed">
                在左侧给当前剪辑命名。继续剪辑后，可在这里对比镜头顺序、画面、配音、台词与配乐的变化，随时恢复旧方案。
              </p>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
