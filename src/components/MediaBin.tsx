import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Grid2x2,
  LayoutList,
  Link2,
  Plus,
  RefreshCw,
  Replace,
} from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import {
  buildBinItems,
  filterBinItems,
  formatDuration,
  formatFps,
  formatResolution,
  usageLabel,
  type BinKindFilter,
  type BinViewMode,
} from "../lib/mediaBin";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

const KIND_OPTIONS: { id: BinKindFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "picture", label: "画面" },
  { id: "voice", label: "配音" },
  { id: "music", label: "配乐" },
];

export function MediaBin({
  onBatchImport,
  onRelink,
}: {
  onBatchImport: () => void;
  onRelink: (assetId?: string) => void;
}) {
  const project = useWorkbenchStore((s) => s.project);
  const missingAssetIds = useWorkbenchStore((s) => s.missingAssetIds);
  const insertAssetToTimeline = useWorkbenchStore((s) => s.insertAssetToTimeline);
  const replaceSelectedShotAsset = useWorkbenchStore((s) => s.replaceSelectedShotAsset);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const [kind, setKind] = useState<BinKindFilter>("all");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<BinViewMode>("grid");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const items = useMemo(
    () => filterBinItems(buildBinItems(project, new Set(missingAssetIds)), kind, query),
    [project, missingAssetIds, kind, query],
  );

  return (
    <section
      aria-label="素材库"
      className="w-72 bg-surface-900 border-r border-surface-700/80 flex flex-col shrink-0 min-h-0"
    >
      <div className="p-2.5 border-b border-surface-700/80 space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold">素材库</h2>
          <div className="flex items-center gap-1">
            <button
              title="网格视图"
              aria-pressed={view === "grid"}
              className={`p-1 rounded ${view === "grid" ? "bg-indigo-600" : "hover:bg-surface-800"}`}
              onClick={() => setView("grid")}
            >
              <Grid2x2 size={13} />
            </button>
            <button
              title="列表视图"
              aria-pressed={view === "list"}
              className={`p-1 rounded ${view === "list" ? "bg-indigo-600" : "hover:bg-surface-800"}`}
              onClick={() => setView("list")}
            >
              <LayoutList size={13} />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-4 gap-1 bg-surface-950 p-1 rounded">
          {KIND_OPTIONS.map((option) => (
            <button
              key={option.id}
              onClick={() => setKind(option.id)}
              className={`py-1 rounded text-[11px] ${
                kind === option.id ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <input
          aria-label="筛选素材"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="文件名或镜头号"
          className="w-full bg-surface-950 border border-surface-700 rounded px-2 py-1.5 text-xs outline-none focus:border-indigo-500"
        />
        <div className="flex gap-1">
          <button
            className="flex-1 py-1.5 rounded bg-indigo-600/20 text-indigo-200 hover:bg-indigo-600/30"
            onClick={onBatchImport}
          >
            批量导入
          </button>
          <button
            className="px-2 py-1.5 rounded bg-surface-800 hover:bg-surface-700"
            title="检测并重链缺失素材"
            onClick={() => onRelink()}
          >
            <Link2 size={13} />
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto p-2">
        {!items.length ? (
          <p className="text-center text-slate-500 py-10">没有符合筛选的素材</p>
        ) : view === "grid" ? (
          <div className="grid grid-cols-2 gap-2">
            {items.map((item) => (
              <BinCard
                key={item.asset.id}
                item={item}
                selected={selectedId === item.asset.id}
                onSelect={() => setSelectedId(item.asset.id)}
              />
            ))}
          </div>
        ) : (
          <div className="space-y-1">
            {items.map((item) => (
              <BinRow
                key={item.asset.id}
                item={item}
                selected={selectedId === item.asset.id}
                onSelect={() => setSelectedId(item.asset.id)}
              />
            ))}
          </div>
        )}
      </div>

      <div className="p-2 border-t border-surface-700/80 grid grid-cols-2 gap-1">
        <button
          disabled={!selectedId}
          className="flex items-center justify-center gap-1 py-1.5 rounded bg-surface-800 disabled:opacity-40"
          onClick={() => {
            if (!selectedId) return;
            insertAssetToTimeline(selectedId);
            showToast("success", "已插入时间线，可撤销");
          }}
        >
          <Plus size={12} />
          插入时间线
        </button>
        <button
          disabled={!selectedId}
          className="flex items-center justify-center gap-1 py-1.5 rounded bg-surface-800 disabled:opacity-40"
          onClick={() => {
            if (!selectedId) return;
            const messages = replaceSelectedShotAsset(selectedId);
            showToast(messages.length ? "info" : "success", messages[0] ?? "已替换当前镜头素材");
          }}
        >
          <Replace size={12} />
          替换当前镜头
        </button>
        <button
          disabled={!selectedId}
          className="col-span-2 flex items-center justify-center gap-1 py-1.5 rounded bg-surface-800 disabled:opacity-40"
          onClick={() => selectedId && onRelink(selectedId)}
        >
          <RefreshCw size={12} />
          替换或重链所选素材
        </button>
      </div>
    </section>
  );
}

function BinCard({
  item,
  selected,
  onSelect,
}: {
  item: ReturnType<typeof buildBinItems>[number];
  selected: boolean;
  onSelect: () => void;
}) {
  const thumb = toPlayableUrl(item.asset.thumbnail_path);
  return (
    <button
      onClick={onSelect}
      className={`text-left rounded-lg overflow-hidden border ${
        selected ? "border-indigo-500 ring-1 ring-indigo-500/40" : "border-surface-700"
      }`}
    >
      <div className="h-16 bg-black flex items-center justify-center overflow-hidden relative">
        {thumb ? (
          <img src={thumb} alt="" className="w-full h-full object-cover" />
        ) : (
          <span className="text-[10px] text-slate-500">{item.role === "picture" ? "画面" : "音频"}</span>
        )}
        {item.missing && (
          <span className="absolute top-1 left-1 text-rose-300">
            <AlertTriangle size={12} />
          </span>
        )}
      </div>
      <div className="p-1.5 space-y-0.5">
        <p className="truncate text-[11px]" title={item.asset.file_name}>
          {item.asset.file_name}
        </p>
        <p className="text-[10px] text-slate-400">
          {formatResolution(item.asset)} · {formatFps(item.asset)} · {formatDuration(item.asset.duration_us)}
        </p>
        <p className={`text-[10px] ${item.usage ? "text-emerald-300" : "text-slate-500"}`}>
          {item.missing ? "文件缺失" : usageLabel(item.usage)}
        </p>
      </div>
    </button>
  );
}

function BinRow({
  item,
  selected,
  onSelect,
}: {
  item: ReturnType<typeof buildBinItems>[number];
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      onClick={onSelect}
      className={`w-full text-left rounded px-2 py-1.5 border ${
        selected ? "border-indigo-500 bg-indigo-500/10" : "border-transparent hover:bg-surface-800"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px]">{item.asset.file_name}</span>
        <span className={`text-[10px] ${item.missing ? "text-rose-300" : "text-slate-400"}`}>
          {item.missing ? "缺失" : usageLabel(item.usage)}
        </span>
      </div>
      <p className="text-[10px] text-slate-500">
        {formatResolution(item.asset)} · {formatFps(item.asset)} · {formatDuration(item.asset.duration_us)}
      </p>
    </button>
  );
}
