import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTauriEnv } from "./api";
import { uid } from "./time";
import type { Project } from "../types/vedia";
import { validateProject } from "./projectValidation";
import {
  type BrowserSession,
  notifyDrafts,
  restoreBrowserDraft,
  startBrowserSession,
  watchDrafts,
} from "./browserRecovery";
import { listDrafts, removeDraft, type BrowserDraft } from "./browserRecoveryStore";

interface NativeDraft {
  browser?: false;
  id: string;
  timestamp: number;
  project: Project;
}

export type Draft = NativeDraft | BrowserDraft;

/** Call switchDocument(draft) only after accepting the restored project.
 * Otherwise release the staged object URLs and the temporary editor lock. */
export async function restoreDraft(draft: Draft): Promise<{ project: Project; release: () => void }> {
  if (isTauriEnv()) {
    if (!draft.browser) {
      validateProject(draft.project);
      return { project: draft.project, release() {} };
    }
  } else if (draft.browser) return restoreBrowserDraft(draft);
  throw new Error("这份草稿不属于当前环境，请使用原应用恢复。");
}

let connection: Promise<IDBDatabase> | undefined;

function database() {
  if (!connection) {
    connection = new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open("vedia-workbench", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("recovery", { keyPath: "id" });
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }
  return connection;
}

// Serialize reads, updates and removals. A save must never be followed by an older
// in-flight snapshot, including the first time IndexedDB is opened.
let pending: Promise<unknown> = Promise.resolve();
function transaction<T>(operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const request = pending.then(async () => {
    const db = await database();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction("recovery", "readwrite");
      const result = operation(tx.objectStore("recovery"));
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
    });
  });
  pending = request.catch(() => undefined);
  return request;
}

interface Session {
  id: string;
  browser?: BrowserSession;
  wrote: boolean;
  closed?: boolean;
  armed?: boolean;
  requested?: Project;
  assets?: Project["assets"];
  revision: number;
  clearing?: Promise<void>;
}

function begin(desktop: boolean, draft?: Draft): Session {
  const state = { wrote: !!draft, revision: 0 };
  if (desktop) return { ...state, id: draft?.id ?? uid() };
  const { session, existing } = startBrowserSession(draft?.browser ? draft : undefined);
  return { ...state, id: session.id, browser: session, requested: existing };
}

export function useRecovery(project: Project, dirty: boolean) {
  const [desktop] = useState(isTauriEnv);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [failed, setFailed] = useState(false);
  const [last, setLast] = useState(0);
  const [session, setSession] = useState(() => begin(desktop));
  const active = useRef(session);
  const timer = useRef<number>();
  const since = useRef(0);
  const issue = useRef(false);
  const edited = useRef(dirty);
  const reload = useRef(() => {});

  function failure() {
    issue.current = true;
    // Some standalone HTML origins do not offer persistent storage. Merely
    // opening the app or previewing a sample should not interrupt the user.
    if (desktop || edited.current) setFailed(true);
  }

  function cancel() {
    window.clearTimeout(timer.current);
    since.current = 0;
  }

  useEffect(() => {
    let request = 0;
    function refresh() {
      const ticket = ++request;
      const load = desktop
        ? transaction<NativeDraft[]>((s) => s.getAll()).then((rows) =>
            rows
              .filter((d) => d.project?.schema_version === 2)
              .sort((a, b) => b.timestamp - a.timestamp),
          )
        : listDrafts();
      load
        .then((rows) => {
          if (ticket === request) setDrafts(rows.filter((d) => d.id !== active.current.id));
        })
        .catch(() => {
          if (ticket === request) failure();
        });
    }
    reload.current = refresh;
    refresh();
    const stop = desktop ? undefined : watchDrafts(refresh);
    return () => {
      ++request;
      stop?.();
      reload.current = () => {};
    };
  }, [desktop]);

  async function remove(id: string) {
    const draft = drafts.find((d) => d.id === id);
    if (!draft || id === active.current.id) return;
    try {
      if (draft.browser) {
        await removeDraft(draft);
        notifyDrafts();
      } else await transaction((s) => s.delete(id));
      setDrafts((list) => list.filter((d) => d.id !== id));
    } catch {
      failure();
      reload.current();
    }
  }

  async function clear(target: Session) {
    target.armed = false;
    if (target.clearing) await target.clearing;
    if (!target.wrote) return;
    target.wrote = false;
    target.requested = undefined;
    const revision = ++target.revision;
    const job = (async () => {
      try {
        if (target.browser) await target.browser.clear();
        else await transaction((s) => s.delete(target.id));
      } catch {
        if (target.revision === revision) {
          target.wrote = true;
          failure();
        }
      }
    })();
    target.clearing = job;
    try {
      await job;
    } finally {
      if (target.clearing === job) target.clearing = undefined;
    }
  }

  // A switch invalidates old timers immediately, before React re-renders.
  // Each page has a distinct session even for copies with the same project ID.
  function switchDocument(draft?: Draft) {
    const next = begin(desktop, draft);
    const previous = active.current;
    cancel();
    active.current = next;
    previous.closed = true;
    void clear(previous);
    previous.browser?.close();
    setSession(next);
    setLast(draft?.timestamp ?? 0);
    if (!desktop) setFailed(false);
    if (draft) setDrafts((list) => list.filter((d) => d.id !== draft.id));
  }

  useEffect(() => () => session.browser?.close(), [session]);
  useLayoutEffect(() => {
    if (active.current !== session || session.closed) return;
    edited.current = dirty;
    const mediaChanged = project.assets !== session.assets;
    session.assets = project.assets;
    if (!dirty) {
      cancel();
      session.armed = false;
      void clear(session).then(() => reload.current());
      setLast(0);
      if (!desktop) setFailed(false);
      return;
    }
    if (issue.current) setFailed(true);
    session.armed = true;
    session.browser?.begin();
    if (session.requested === project) {
      cancel();
      return;
    }

    function snapshot(urgent = false) {
      if (
        !session.armed ||
        session.closed ||
        active.current !== session ||
        session.requested === project
      )
        return;
      cancel();
      const revision = ++session.revision;
      const timestamp = Date.now();
      session.requested = project;
      session.wrote = true;
      const save = session.browser
        ? session.browser.save(project, timestamp, urgent)
        : transaction((s) => s.put({ id: session.id, timestamp, project } satisfies NativeDraft));
      save
        .then(() => {
          if (active.current === session && revision === session.revision) {
            issue.current = false;
            setFailed(false);
            setLast(timestamp);
          }
        })
        .catch(() => {
          if (active.current === session && revision === session.revision) {
            session.requested = undefined;
            failure();
          }
        });
    }

    if (session.browser && mediaChanged && project.assets.length) {
      // Give large new media a head start rather than waiting for idle or
      // trying to serialize it for the first time as the page closes.
      snapshot();
    } else {
      if (!since.current) since.current = Date.now();
      timer.current = window.setTimeout(
        snapshot,
        Math.max(0, Math.min(2000, 10000 - (Date.now() - since.current))),
      );
    }
    const flush = () => snapshot(true);
    const hide = () => {
      if (document.hidden) flush();
    };
    document.addEventListener("visibilitychange", hide);
    if (session.browser) {
      window.addEventListener("pagehide", flush);
      window.addEventListener("beforeunload", flush);
    }
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, [project, dirty, desktop, session]);

  async function discard() {
    const current = active.current;
    current.closed = true;
    current.armed = false;
    cancel();
    await clear(current);
    current.browser?.close();
  }
  async function flush() {
    const current = active.current;
    cancel();
    current.armed = false;
    await clear(current);
    reload.current();
  }
  return { session: session.id, drafts, remove, switchDocument, discard, flush, failed, last };
}
