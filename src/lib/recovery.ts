import { useEffect, useRef, useState } from "react";
import { isTauriEnv } from "./api";
import { uid } from "./time";
import type { Project } from "../types/vedia";

export interface Draft {
  id: string;
  timestamp: number;
  project: Project;
}

let connection: Promise<IDBDatabase> | undefined;

function database() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve,reject) => {
      const open = indexedDB.open("vedia-workbench", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("recovery", { keyPath:"id" });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }
  return connection;
}

// Serialize reads, updates and removals. A save must never be followed by an older
// in-flight snapshot, including the first time IndexedDB is opened.
let pending: Promise<unknown> = Promise.resolve();
function transaction<T>(operation:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T> {
  const request = pending.then(async () => {
    const db = await database();
    return new Promise<T>((resolve,reject) => {
      const tx = db.transaction("recovery","readwrite");
      const result = operation(tx.objectStore("recovery"));
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
    });
  });
  pending = request.catch(() => undefined);
  return request;
}

export function useRecovery(project:Project,dirty:boolean) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [failed,setFailed] = useState(false);
  const [last,setLast] = useState(0);
  const [session,setSession] = useState(uid);
  const latest = useRef(project);
  const timer = useRef<number>();
  const since = useRef(0);
  const wrote = useRef(false);
  const closing = useRef(false);
  const enabled = isTauriEnv();

  function cancel() {
    window.clearTimeout(timer.current);
    since.current=0;
  }

  useEffect(() => {
    if (!enabled) return;
    let active=true;
    transaction<Draft[]>(s=>s.getAll()).then(rows=>{
      if(active) setDrafts(rows.filter(d=>d.project?.schema_version===2).sort((a,b)=>b.timestamp-a.timestamp));
    }).catch(()=>setFailed(true));
    return ()=>{active=false;};
  },[enabled]);

  function remove(id:string) {
    return transaction(s=>s.delete(id)).then(()=>{
      setDrafts(list=>list.filter(d=>d.id!==id));
    }).catch(()=>setFailed(true));
  }

  // Each editing session gets an independent key, even for copies with the same project ID.
  function switchDocument(recovered?:Draft) {
    cancel();
    if (enabled && wrote.current) void remove(session);
    wrote.current=!!recovered;
    setSession(recovered?.id ?? uid());
    setLast(recovered?.timestamp ?? 0);
    if(recovered) setDrafts(list=>list.filter(d=>d.id!==recovered.id));
  }

  useEffect(()=>{
    if(!enabled) return;
    latest.current=project;
    if(!dirty) {
      cancel();
      if(wrote.current) {
        wrote.current=false;
        void remove(session);
        setLast(0);
      }
      return;
    }
    if(!since.current) since.current=Date.now();
    const snapshot=()=>{
      if(closing.current) return;
      cancel();
      const draft:Draft={id:session, timestamp:Date.now(), project:latest.current};
      wrote.current=true;
      void transaction(s=>s.put(draft)).then(()=>{
        if(latest.current===draft.project && wrote.current) setLast(draft.timestamp);
      }).catch(()=>setFailed(true));
    };
    timer.current = window.setTimeout(snapshot,Math.max(0, Math.min(2000,10000-(Date.now()-since.current))));
    const hide=()=>{if(document.hidden) snapshot();};
    document.addEventListener("visibilitychange",hide);
    return ()=>{
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange",hide);
    };
  },[project,dirty,enabled,session]);

  async function discard() {
    closing.current=true;
    cancel();
    if(enabled && wrote.current) await remove(session);
  }

  return {session,drafts,remove,switchDocument,discard,failed,last};
}
