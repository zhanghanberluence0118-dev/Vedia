// Browser backups must never share a database with native recovery records,
// which can contain ordinary filesystem paths and have different lifetimes.
const databaseName = "vedia-browser-recovery";
export const drafts = "drafts",
  documents = "documents",
  media = "media",
  chunks = "chunks";
export const stores = [drafts, documents, media, chunks];
let connection: IDBDatabase | undefined;
let opening: Promise<IDBDatabase> | undefined;
let generation = 0;
export const connectionGeneration = () => generation;
function connect() {
  if (opening) return opening;
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore(drafts, { keyPath: "id" });
      request.result.createObjectStore(documents, { keyPath: "id" });
      request.result.createObjectStore(media, { keyPath: ["draft", "token"] });
      const parts = request.result.createObjectStore(chunks, {
        keyPath: ["draft", "token", "batch", "offset"],
      });
      parts.createIndex("pending", "pending");
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("本机草稿存储被占用。"));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) return db.close();
      db.onversionchange = db.onclose = () => {
        if (connection === db) {
          connection = undefined;
          ++generation;
        }
        db.close();
      };
      connection = db;
      resolve(db);
    };
  }).finally(() => {
    opening = undefined;
  });
  return opening;
}

type Schedule<T> = (tx: IDBTransaction, abort: (error: unknown) => void) => () => T;

// Queue operations synchronously on a warm database, including on pagehide.
// Resolve only after commit. An exception while queuing a large Blob must
// roll back the metadata, document and any deletes in this transaction too.
export function transaction<T>(
  names: string[],
  mode: IDBTransactionMode,
  schedule: Schedule<T>,
): Promise<T> {
  function start(db: IDBDatabase) {
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(names, mode);
      let error: unknown, finish: () => T;
      function abort(reason: unknown) {
        error = reason;
        tx.abort();
      }
      tx.onabort = () => reject(error ?? tx.error ?? new Error("无法读写本机草稿。"));
      tx.oncomplete = () => {
        try {
          resolve(finish());
        } catch (e) {
          reject(e);
        }
      };
      try {
        finish = schedule(tx, abort);
      } catch (e) {
        abort(e);
      }
    });
  }
  return connection ? start(connection) : connect().then(start);
}

export const range = (...keys: string[]) => IDBKeyRange.bound(keys, [...keys, []]);
export const lockName = (id: string) => databaseName + ":" + id;

// A live document owns its row. Without Web Locks, recovery keeps a new
// independent ID and retires the source only after a successful replacement.
const releasing = new Map<string, Promise<unknown>>();
export async function claim(id: string): Promise<(() => void) | undefined> {
  if (!navigator.locks?.request) return;
  await Promise.resolve();
  await releasing.get(id);
  return new Promise((resolve, reject) => {
    const held = navigator.locks.request(lockName(id), { ifAvailable: true }, (lock) => {
      if (!lock) {
        reject(new Error("这份草稿正在另一页编辑，请先在那里保存或关闭。"));
        return;
      }
      return new Promise<void>((release) =>
        resolve(() => {
          // A cancelled restore can be retried immediately on the same page.
          releasing.set(id, held);
          release();
        }),
      );
    });
    held.catch(reject).finally(() => {
      if (releasing.get(id) === held) releasing.delete(id);
    });
  });
}
