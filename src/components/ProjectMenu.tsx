import { useEffect, useRef, useState } from "react";
import { FilePlus2, History, Save, Trash2, X } from "lucide-react";
import { importSrtDialog, isTauriEnv } from "../lib/api";
import { applySrtToShots, parseSrt } from "../lib/subtitles";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Draft } from "../lib/recovery";
import type { RecentProject } from "../lib/workspace";

interface Props {
  drafts: Draft[];
  last:number;
  failed:boolean;
  path:string | null;
  close:()=>void;
  deliver:(kind:"srt"|"csv")=>void;
  cacheLabel?:string;
  clearCache?:()=>void;
  create:()=>void;
  saveAs:()=>void;
  restore:(draft:Draft)=>void;
  remove:(id:string)=>void;
  recent?:RecentProject[];
  openRecent?:(path:string)=>void;
  clearMedia?:()=>void;
}

export function ProjectMenu({drafts,last,failed,path,close,create,saveAs,restore,remove,deliver,cacheLabel,clearCache,recent,openRecent,clearMedia}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [deleting,setDeleting] = useState("");
  const importSrt = async (file?: File) => {
    const store = useWorkbenchStore.getState();
    try {
      if (file) {
        const assigned = applySrtToShots(assembleEpisode(store.project), parseSrt(await file.text()));
        if (!assigned.size) throw new Error("字幕时间轴与当前镜头对不上。");
        store.applyImportedSubtitles(Object.fromEntries(assigned));
        store.showToast("success", `已导入 ${assigned.size} 镜字幕`);
        return;
      }
      if (!isTauriEnv()) {
        fileInput.current?.click();
        return;
      }
      const next = await importSrtDialog(store.project);
      if (next) {
        const assigned: Record<string, string> = {};
        for (const episode of next.episodes)
          for (const scene of episode.scenes)
            for (const shot of scene.shots)
              if (shot.dialogue_text.trim()) assigned[shot.id] = shot.dialogue_text;
        store.applyImportedSubtitles(assigned);
        store.showToast("success", "已按当前时间线导入 SRT 字幕");
      }
    } catch (err) {
      store.showToast("error", err instanceof Error ? err.message : String(err));
    }
  };
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  return <dialog ref={dialog} onCancel={close} aria-label="工程管理" className="bg-surface-900 text-slate-100 rounded-xl border border-surface-700 w-[510px] p-5 backdrop:bg-black/70 text-xs whitespace-normal">
    <div className="flex items-center justify-between">
      <h2 className="text-base font-semibold">工程管理</h2>
      <button title="关闭工程面板" onClick={close}><X size={16}/></button>
    </div>
    <p className="text-slate-400 break-all my-3">{path ?? "当前工程尚未保存到文件"}</p>
    <div className="flex gap-3 mb-6">
      <button className="flex items-center gap-2 p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={create}><FilePlus2 size={15}/>新建空白工程</button>
      <button className="flex items-center gap-2 p-3 rounded bg-indigo-600 hover:bg-indigo-500" onClick={saveAs}><Save size={15}/>另存为…</button>
    </div>
    {!!recent?.length && openRecent && (
      <>
        <h3 className="text-sm font-semibold border-t pt-4">最近工程</h3>
        <div className="mt-2 mb-4 space-y-1">
          {recent.map((item) => (
            <button
              key={item.path}
              className="w-full text-left p-2 rounded bg-surface-950 hover:bg-surface-800"
              onClick={() => openRecent(item.path)}
            >
              <div className="truncate text-slate-100">{item.name}</div>
              <div className="truncate text-slate-500">{item.path}</div>
            </button>
          ))}
        </div>
      </>
    )}
    <h3 className="text-sm font-semibold border-t pt-4">本集交付</h3>
    <p className="text-slate-400 mt-2">无需编码视频。清单包含镜头时间、台词、选用文件名和备注。</p>
    <div className="flex gap-3 my-4">
      <button className="p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={()=>deliver("srt")}>导出字幕 SRT</button>
      <button className="p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={()=>void importSrt()}>导入字幕 SRT</button>
      <input
        ref={fileInput}
        type="file"
        accept=".srt,text/plain"
        aria-label="选择 SRT 字幕"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void importSrt(file);
        }}
      />
      <button className="p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={()=>deliver("csv")}>导出分镜清单 CSV</button>
    </div>
    {clearCache && (
      <>
        <h3 className="text-sm font-semibold border-t pt-4">预览缓存</h3>
        <p className="text-slate-400 mt-2">轻量预览只在系统无法直接播放时生成，占用有上限，可随时清空。原片不会被改写。</p>
        <div className="flex items-center gap-3 my-3">
          <span className="text-slate-300">{cacheLabel ?? "尚未生成预览缓存"}</span>
          <button className="p-2 rounded bg-surface-800 hover:bg-surface-700" onClick={clearCache}>清空预览缓存</button>
        </div>
      </>
    )}
    {clearMedia && (
      <div className="border-t pt-4 mb-4">
        <h3 className="text-sm font-semibold">本机缓存</h3>
        <p className="text-slate-400 mt-2">缩略图、波形峰值和响度测量只保存在本机缓存，可随时清理，不会改动工程文件或原素材。</p>
        <button className="mt-3 p-3 rounded bg-surface-800 hover:bg-surface-700" onClick={clearMedia}>清理波形与响度缓存</button>
      </div>
    )}
    <h3 className="flex items-center gap-2 font-semibold text-sm border-t pt-4"><History size={15}/>本机恢复草稿</h3>
    <p className="text-slate-400 mt-2 mb-3 leading-relaxed">桌面版在停笔约 2 秒后记录未保存的修改，连续编辑时约每 10 秒记录一次。草稿只含工程数据和素材路径。恢复后需要另行保存。</p>
    {failed && <p className="text-amber-300">本机恢复存储异常，请手动保存工程。</p>}
    {!!last && <p className="text-emerald-300">本次编辑最近备份于 {new Date(last).toLocaleTimeString()}</p>}
    <div className="mt-3 max-h-64 overflow-auto space-y-2">
      {!drafts.length && <p className="text-slate-400 p-4 text-center rounded bg-surface-950">没有其他待恢复的草稿</p>}
      {drafts.map(d=><div key={d.id} className="flex items-center gap-3 rounded-lg bg-surface-950 p-3">
        <div className="flex-1 min-w-0">
          <p className="text-sm truncate">{d.project.name || "未命名工程"}</p>
          <p className="text-slate-400 mt-1">{new Date(d.timestamp).toLocaleString()} · {d.project.episodes.length} 集</p>
        </div>
        {deleting===d.id ? <>
          <button onClick={()=>setDeleting("")}>取消</button>
          <button className="text-rose-300" onClick={()=>remove(d.id)}>确认删除草稿</button>
        </> : <>
          <button className="text-indigo-300" onClick={()=>restore(d)}>恢复副本</button>
          <button title="删除草稿" onClick={()=>setDeleting(d.id)}><Trash2 size={14}/></button>
        </>}
      </div>)}
    </div>
  </dialog>;
}
