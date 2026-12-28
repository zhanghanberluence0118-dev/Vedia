import { EpisodeCuts } from "./EpisodeCuts";
import { useEffect, useRef, useState } from "react";
import {
  History,
  ArrowDown,
  ArrowUp,
  Copy,
  Pencil,
  Search,
  X,
  Mic,
  Plus,
  Star,
  Trash2,
  Video,
} from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

function SectionName({ id, title, label }: { id: string; title: string; label: string }) {
  const [editing, setEditing] = useState(false);
  const rename = useWorkbenchStore((s) => s.renameSection);
  if (!editing)
    return (
      <button
        className="flex items-center gap-1 min-w-0 text-[11px] text-slate-300 hover:text-white"
        onClick={() => setEditing(true)}
        title={label}
      >
        <span className="truncate">{title}</span>
        <Pencil size={11} className="shrink-0" />
      </button>
    );
  return (
    <input
      aria-label={label}
      autoFocus
      defaultValue={title}
      maxLength={80}
      className="bg-surface-950 text-xs p-1 min-w-0 flex-1 rounded"
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.currentTarget.value = title;
          e.currentTarget.blur();
        }
      }}
      onBlur={(e) => {
        rename(id, e.currentTarget.value);
        setEditing(false);
      }}
    />
  );
}

export function ScriptSidebar() {
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);
  const selectedShotIds = useWorkbenchStore((s) => s.selectedShotIds);
  const selectShot = useWorkbenchStore((s) => s.selectShot);
  const addEpisode = useWorkbenchStore((s) => s.addEpisode);
  const selectEpisode = useWorkbenchStore((s) => s.selectEpisode);
  const addScene = useWorkbenchStore((s) => s.addScene);
  const addShot = useWorkbenchStore((s) => s.addShot);
  const deleteShot = useWorkbenchStore((s) => s.deleteShot);
  const moveShot = useWorkbenchStore((s) => s.moveShot);

  const activeEp =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));

  const [cutsOpen, setCutsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const reset = () => {
    setQuery("");
    setFilter("all");
  };
  const search = useRef<HTMLInputElement>(null);
  const duplicate = useWorkbenchStore((s) => s.duplicateShot);
  useEffect(() => {
    reset();
    const onFind = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.code === "KeyF" &&
        !document.querySelector('dialog[open], [role="dialog"]')
      ) {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener("keydown", onFind);
    return () => window.removeEventListener("keydown", onFind);
  }, [project.id, activeEp?.id]);
  const selectedCard = useRef<HTMLDivElement>(null);
  useEffect(() => {
    selectedCard.current?.scrollIntoView({ block: "nearest" });
  }, [selectedShotId, query, filter]);

  if (!activeEp) return null;
  const all = activeEp.scenes.flatMap((sc) => sc.shots);
  const keyword = query.trim().toLocaleLowerCase();
  const filtering = !!keyword || filter !== "all";
  const scenes = activeEp.scenes
    .map((scene) => ({
      ...scene,
      shots: scene.shots.filter((shot) => {
        if (filter === "picture" && shot.active_picture_id) return false;
        if (filter === "voice" && (!shot.dialogue_text.trim() || shot.active_voice_id))
          return false;
        if (
          filter === "star" &&
          ![...shot.picture_takes, ...shot.voice_takes].some((t) => t.rating === "starred")
        )
          return false;
        if (!keyword) return true;
        return [
          scene.title,
          shot.title,
          shot.dialogue_text,
          shot.picture_description,
          ...[...shot.picture_takes, ...shot.voice_takes].flatMap((t) => [
            t.note,
            t.label,
            assetMap.get(t.asset_id)?.file_name,
          ]),
        ].some((value) => value?.toLocaleLowerCase().includes(keyword));
      }),
    }))
    .filter((sc) => !filtering || sc.shots.length);
  const shown = scenes.flatMap((sc) => sc.shots);
  const ready = all.filter((shot) => shot.active_picture_id).length;

  return (
    <aside className="w-64 bg-surface-900 border-r border-surface-700/80 flex flex-col shrink-0 select-none">
      {/* Episode tabs */}
      <div className="p-2 border-b border-surface-700/80 flex items-center gap-1.5 overflow-x-auto">
        {project.episodes.map((ep) => {
          const active = ep.id === activeEp.id;
          return (
            <button
              key={ep.id}
              onClick={() => selectEpisode(ep.id)}
              className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap transition ${
                active
                  ? "bg-indigo-600 text-white"
                  : "bg-surface-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {ep.title}
            </button>
          );
        })}
        <button
          onClick={addEpisode}
          className="p-1 rounded bg-surface-800 hover:bg-surface-700 text-slate-400 hover:text-white transition shrink-0"
          title="新建一集"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="p-2 space-y-2 border-b border-surface-800">
        <div className="flex items-center justify-between gap-2">
          <SectionName
            key={activeEp.id}
            id={activeEp.id}
            title={activeEp.title}
            label="重命名本集"
          />
          <span className="text-[10px] text-slate-400 shrink-0 tabular-nums">
            已选画面 {ready} / {all.length}
          </span>
        </div>
        <div className="h-1 rounded bg-surface-700 overflow-hidden">
          <div
            className="bg-indigo-400 h-full"
            style={{ width: (100 * ready) / Math.max(1, all.length) + "%" }}
          />
        </div>
        <div className="flex gap-1 text-xs">
          <div className="flex flex-1 min-w-0 items-center px-1.5 gap-1 rounded border border-surface-700 bg-surface-950 focus-within:border-indigo-400">
            <Search size={13} className="text-slate-400 shrink-0" />
            <input
              ref={search}
              type="text"
              aria-label="查找分镜"
              placeholder="搜索镜头、台词…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="bg-transparent min-w-0 w-full outline-none py-1.5"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  reset();
                  e.currentTarget.blur();
                }
                if (e.key === "Enter" && shown.length) {
                  selectShot(shown[0].id);
                  e.currentTarget.blur();
                }
              }}
            />
            {query && (
              <button onClick={() => setQuery("")} title="清空搜索">
                <X size={12} />
              </button>
            )}
          </div>
          <select
            aria-label="筛选镜头"
            className="bg-surface-800 rounded px-1"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">全部</option>
            <option value="picture">缺画面</option>
            <option value="voice">待配音</option>
            <option value="star">有星标</option>
          </select>
        </div>
        {filtering && (
          <div className="flex justify-between text-[11px] text-slate-400">
            {shown.length ? `找到 ${shown.length} 镜` : "没有匹配的镜头"}
            <button className="text-indigo-300" onClick={reset}>
              显示全部
            </button>
          </div>
        )}
      </div>
      {/* Scene & Shot list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-3">
        {scenes.map((scene) => (
          <div key={scene.id} className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <SectionName id={scene.id} title={scene.title} label="重命名场次" />
              <button
                onClick={() => {
                  reset();
                  addShot(scene.id);
                }}
                className="shrink-0 flex items-center gap-0.5 text-[11px] text-indigo-400 hover:text-indigo-300 transition"
                title="在此场新增镜头"
              >
                <Plus className="w-3 h-3" />
                加镜头
              </button>
            </div>

            <div className="space-y-1">
              {scene.shots.map((shot, idx) => {
                const isSelected = selectedShotIds.includes(shot.id) || shot.id === selectedShotId;
                const activePic = shot.picture_takes.find((t) => t.id === shot.active_picture_id);
                const picAsset = activePic ? assetMap.get(activePic.asset_id) : null;
                const thumbUrl = toPlayableUrl(picAsset?.thumbnail_path);
                const starredCount = shot.picture_takes.filter(
                  (t) => t.rating === "starred",
                ).length;

                return (
                  <div
                    key={shot.id}
                    ref={isSelected ? selectedCard : undefined}
                    data-shot-drop={shot.id}
                    onClick={(event) => selectShot(shot.id, true, event)}
                    className={`group rounded-lg p-2 cursor-pointer border transition ${
                      isSelected
                        ? "bg-indigo-500/15 border-indigo-500/60"
                        : "bg-surface-850 border-transparent hover:border-surface-700 hover:bg-surface-800"
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {/* Mini thumbnail */}
                      <div className="w-11 h-14 rounded bg-surface-950 border border-surface-700/80 overflow-hidden shrink-0 flex items-center justify-center">
                        {thumbUrl ? (
                          <img
                            loading="lazy"
                            src={thumbUrl}
                            alt=""
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Video className="w-4 h-4 text-slate-600" />
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-medium text-slate-100 truncate">
                            {shot.title}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            {starredCount > 0 && (
                              <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
                            )}
                            <span
                              className={`text-[10px] px-1.5 py-0.2 rounded font-mono ${
                                shot.picture_takes.length > 0
                                  ? "bg-indigo-500/20 text-indigo-300"
                                  : "bg-surface-800 text-slate-500"
                              }`}
                            >
                              {shot.picture_takes.length}v
                            </span>
                            {shot.active_voice_id && <Mic className="w-3 h-3 text-emerald-400" />}
                          </div>
                        </div>

                        <p className="text-[11px] text-slate-400 line-clamp-2 mt-1 leading-snug">
                          {shot.dialogue_text ||
                            shot.picture_description ||
                            "点击右侧导入抽卡版本..."}
                        </p>
                      </div>
                    </div>

                    {/* Hover quick reorder/delete */}
                    <div className="flex items-center gap-1 mt-1.5 pt-1 border-t border-surface-700/50 text-[10px] text-slate-400">
                      <span className="mr-auto font-mono">
                        {String(scene.number).padStart(2, "0")} /{" "}
                        {String(shot.number).padStart(2, "0")}
                      </span>
                      <button
                        className="p-0.5 hover:text-white"
                        title="复制镜头及版本"
                        onClick={(e) => {
                          e.stopPropagation();
                          duplicate(shot.id);
                        }}
                      >
                        <Copy size={12} />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          moveShot(shot.id, -1);
                        }}
                        disabled={filtering || idx === 0}
                        className="p-0.5 rounded hover:bg-surface-700 text-slate-400 disabled:opacity-25"
                        title="上移镜头"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          moveShot(shot.id, 1);
                        }}
                        disabled={filtering || idx === scene.shots.length - 1}
                        className="p-0.5 rounded hover:bg-surface-700 text-slate-400 disabled:opacity-25"
                        title="下移镜头"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteShot(shot.id);
                        }}
                        className="p-0.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400"
                        title="删除镜头"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {cutsOpen && (
        <EpisodeCuts
          key={activeEp.id}
          episode={activeEp}
          close={() => setCutsOpen(false)}
          reset={reset}
        />
      )}
      <div className="grid grid-cols-2 gap-1.5 p-2 border-t border-surface-700/80">
        <button
          onClick={() => {
            useWorkbenchStore.getState().setIsPlaying(false);
            setCutsOpen(true);
          }}
          className="flex items-center justify-center gap-1 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 text-xs"
        >
          <History size={13} />
          剪辑方案 {activeEp.cuts?.length ?? 0}
        </button>
        <button
          onClick={() => {
            reset();
            addScene();
          }}
          className="w-full py-1.5 rounded-md bg-surface-800 hover:bg-surface-700 text-xs text-slate-300 flex items-center justify-center gap-1 transition"
        >
          <Plus className="w-3.5 h-3.5" />
          新建场次
        </button>
      </div>
    </aside>
  );
}
