import { ArrowDown, ArrowUp, Mic, Plus, Star, Trash2, Video } from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

export function ScriptSidebar() {
  const project = useWorkbenchStore((s) => s.project);
  const selectedShotId = useWorkbenchStore((s) => s.selectedShotId);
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

  if (!activeEp) return null;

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

      {/* Scene & Shot list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-3">
        {activeEp.scenes.map((scene) => (
          <div key={scene.id} className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 truncate">
                {scene.title}
              </span>
              <button
                onClick={() => addShot(scene.id)}
                className="flex items-center gap-0.5 text-[11px] text-indigo-400 hover:text-indigo-300 transition"
                title="在此场新增镜头"
              >
                <Plus className="w-3 h-3" />
                加镜头
              </button>
            </div>

            <div className="space-y-1">
              {scene.shots.map((shot, idx) => {
                const isSelected = shot.id === selectedShotId;
                const activePic = shot.picture_takes.find((t) => t.id === shot.active_picture_id);
                const picAsset = activePic ? assetMap.get(activePic.asset_id) : null;
                const thumbUrl = toPlayableUrl(picAsset?.thumbnail_path);
                const starredCount = shot.picture_takes.filter((t) => t.rating === "starred").length;

                return (
                  <div
                    key={shot.id}
                    onClick={() => selectShot(shot.id, true)}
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
                          <img src={thumbUrl} alt="" className="w-full h-full object-cover" />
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
                            {shot.active_voice_id && (
                              <Mic className="w-3 h-3 text-emerald-400" />
                            )}
                          </div>
                        </div>

                        <p className="text-[11px] text-slate-400 line-clamp-2 mt-1 leading-snug">
                          {shot.dialogue_text || shot.picture_description || "点击右侧导入抽卡版本..."}
                        </p>
                      </div>
                    </div>

                    {/* Hover quick reorder/delete */}
                    <div className="hidden group-hover:flex items-center justify-end gap-1 mt-1.5 pt-1 border-t border-surface-700/50">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          moveShot(shot.id, -1);
                        }}
                        disabled={idx === 0}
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
                        disabled={idx === scene.shots.length - 1}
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

      {/* Add Scene button */}
      <div className="p-2 border-t border-surface-700/80">
        <button
          onClick={addScene}
          className="w-full py-1.5 rounded-md bg-surface-800 hover:bg-surface-700 text-xs text-slate-300 flex items-center justify-center gap-1 transition"
        >
          <Plus className="w-3.5 h-3.5" />
          新建场次
        </button>
      </div>
    </aside>
  );
}
