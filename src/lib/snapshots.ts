import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriEnv } from "./api";
import { uid } from "./time";
import type { Project, SnapshotInfo } from "../types/vedia";

export const MAX_SNAPSHOTS = 5;
export const SNAPSHOT_IDLE_MS = 2000;
export const SNAPSHOT_MAX_MS = 8000;

interface BrowserSnapshot extends SnapshotInfo {
  project: Project;
}

let connection: Promise<IDBDatabase> | undefined;

function database() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("vedia-snapshots", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("snapshots", { keyPath: "id" });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }
  return connection;
}

function tx<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return database().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction("snapshots", mode);
        const result = operation(transaction.objectStore("snapshots"));
        transaction.oncomplete = () => resolve(result.result);
        transaction.onabort = () => reject(transaction.error);
      }),
  );
}

async function browserList(projectId: string): Promise<BrowserSnapshot[]> {
  const rows = await tx<BrowserSnapshot[]>("readonly", (store) => store.getAll());
  return rows
    .filter((row) => row.project_id === projectId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

async function browserWrite(project: Project): Promise<SnapshotInfo> {
  const created_at = new Date().toISOString();
  const snapshot: BrowserSnapshot = {
    id: uid(),
    path: `idb://${project.id}/${created_at}`,
    created_at,
    project_id: project.id,
    project_name: project.name,
    bytes: JSON.stringify(project).length,
    project: structuredClone(project),
  };
  await tx("readwrite", (store) => store.put(snapshot));
  const listed = await browserList(project.id);
  for (const extra of listed.slice(MAX_SNAPSHOTS)) {
    await tx("readwrite", (store) => store.delete(extra.id));
  }
  return snapshot;
}

export async function writeProjectSnapshot(project: Project): Promise<SnapshotInfo> {
  if (isTauriEnv()) return invoke<SnapshotInfo>("write_snapshot_cmd", { project });
  return browserWrite(project);
}

export async function listProjectSnapshots(projectId: string): Promise<SnapshotInfo[]> {
  if (isTauriEnv()) return invoke<SnapshotInfo[]>("list_snapshots_cmd", { projectId });
  return browserList(projectId);
}

export async function restoreProjectSnapshot(snapshot: SnapshotInfo): Promise<Project> {
  if (isTauriEnv()) return invoke<Project>("restore_snapshot_cmd", { path: snapshot.path });
  const row = await tx<BrowserSnapshot | undefined>("readonly", (store) => store.get(snapshot.id));
  if (!row) throw new Error("找不到指定快照。");
  return row.project;
}

export async function clearProjectSnapshots(projectId: string): Promise<number> {
  if (isTauriEnv()) return invoke<number>("clear_snapshots_cmd", { projectId });
  const listed = await browserList(projectId);
  for (const item of listed) {
    await tx("readwrite", (store) => store.delete(item.id));
  }
  return listed.length;
}

export function useProjectSnapshots(project: Project, dirty: boolean) {
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]);
  const [last, setLast] = useState(0);
  const [failed, setFailed] = useState(false);
  const latest = useRef(project);
  const timer = useRef<number>();
  const since = useRef(0);

  const refresh = () =>
    listProjectSnapshots(project.id)
      .then(setSnapshots)
      .catch(() => setFailed(true));

  useEffect(() => {
    void refresh();
  }, [project.id]);

  useEffect(() => {
    latest.current = project;
    if (!dirty) {
      window.clearTimeout(timer.current);
      since.current = 0;
      return;
    }
    if (!since.current) since.current = Date.now();
    const wait = Math.max(0, Math.min(SNAPSHOT_IDLE_MS, SNAPSHOT_MAX_MS - (Date.now() - since.current)));
    timer.current = window.setTimeout(() => {
      const current = latest.current;
      void writeProjectSnapshot(current)
        .then((info) => {
          setLast(Date.parse(info.created_at) || Date.now());
          return refresh();
        })
        .catch(() => setFailed(true));
      since.current = 0;
    }, wait);
    return () => window.clearTimeout(timer.current);
  }, [project, dirty]);

  return {
    snapshots,
    lastSnapshot: last,
    snapshotFailed: failed,
    refreshSnapshots: refresh,
    restoreSnapshot: restoreProjectSnapshot,
    clearSnapshots: async () => {
      await clearProjectSnapshots(project.id);
      setSnapshots([]);
      setLast(0);
    },
  };
}
