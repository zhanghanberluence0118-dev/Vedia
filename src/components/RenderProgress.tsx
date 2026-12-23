import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../lib/api";

export function RenderProgress({job}:{job:{id:string;percent:number}}){
  const ref=useRef<HTMLDialogElement>(null);
  const [stopping,setStopping]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  async function stop(){
    setStopping(true);
    try { await invoke("cancel_export",{jobId:job.id}); }
    catch(err){setError(errorMessage(err)); setStopping(false);}
  }
  return <dialog ref={ref} aria-label="导出进度" onCancel={e=>e.preventDefault()}
    className="rounded-xl w-96 border border-surface-700 bg-surface-900 backdrop:bg-black/60 p-5 text-slate-100">
    <div className="flex justify-between">
      <strong className="text-sm">{stopping?"正在停止编码…":job.percent>0?"导出 H.264 MP4":"正在准备素材…"}</strong>
      <span className="text-indigo-300 font-mono text-sm">{job.percent}%</span>
    </div>
    <progress aria-label="编码进度" value={job.percent} max={100} className="w-full h-2 my-4 accent-indigo-400"/>
    <p className="text-xs text-slate-400 whitespace-normal">编码完成后才会替换目标视频。取消会移除未完成的临时视频。</p>
    {error && <p role="alert" className="text-rose-300 text-xs">{error}</p>}
    <button className="mt-5 ml-auto block text-xs bg-surface-800 hover:bg-surface-700 rounded px-3 py-2 disabled:opacity-50"
      disabled={stopping||job.percent===100} onClick={stop}>取消导出</button>
  </dialog>;
}
