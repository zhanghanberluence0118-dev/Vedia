import type { Project } from "../types/vedia";
import {
  drafts,
  documents,
  media,
  chunks,
  stores,
  claim,
  transaction,
  range,
  lockName,
} from "./browserRecoveryDatabase";
import { type BinaryFile, stage, readBinary, cleanup, sweep } from "./browserRecoveryBinary";
export { claim };
const missing = "这份草稿已更新或移除，请重新打开工程菜单。";

export interface BrowserDraft {
  browser: true;
  id: string;
  revision: string;
  timestamp: number;
  project: { name: string; episodes: { length: number } };
}
export type StoredFile = { draft: string; token: string; blob: Blob } | BinaryFile;

export function storedBlob(file: StoredFile) {
  return "binary" in file ? readBinary(file) : file.blob;
}

export function validToken(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{1,96}$/.test(value);
}

function summary(item: BrowserDraft): BrowserDraft | undefined {
  const count = item?.project?.episodes?.length;
  if (
    item?.browser !== true ||
    !validToken(item.id) ||
    !validToken(item.revision) ||
    !Number.isSafeInteger(item.timestamp) ||
    item.timestamp < 1 ||
    item.timestamp > 8.64e15 ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 0xffff_ffff ||
    typeof item.project.name !== "string"
  )
    return;
  // Keep no unexpected fields or Blob handles from another same-origin writer.
  return {
    browser: true,
    id: item.id,
    revision: item.revision,
    timestamp: item.timestamp,
    project: { name: item.project.name, episodes: { length: count } },
  };
}

export async function listDrafts(): Promise<BrowserDraft[]> {
  void sweep().catch(() => {});
  const rows = await transaction([drafts], "readonly", (tx) => {
    const request = tx.objectStore(drafts).getAll();
    return () => (request.result as BrowserDraft[]).map(summary);
  });
  const locks = await navigator.locks?.query?.().catch(() => undefined);
  const live = new Set(locks?.held?.map((lock) => lock.name));
  return rows
    .filter((row): row is BrowserDraft => !!row && !live.has(lockName(row.id)))
    .sort((a, b) => b.timestamp - a.timestamp);
}

export function readDraft(draft: BrowserDraft) {
  if (!summary(draft)) throw new Error(missing);
  return transaction([drafts, documents, media], "readonly", (tx) => {
    const header = tx.objectStore(drafts).get(draft.id);
    const document = tx.objectStore(documents).get(draft.id);
    const files = tx.objectStore(media).getAll(range(draft.id));
    return () => {
      const row = summary(header.result);
      if (!row || row.revision !== draft.revision || document.result?.revision !== row.revision)
        throw new Error(missing);
      return {
        project: document.result.project as unknown,
        files: files.result as StoredFile[],
      };
    };
  });
}

export function clearDraft(id: string, revision?: string) {
  return transaction(stores, "readwrite", (tx, abort) => {
    const headers = tx.objectStore(drafts);
    function drop() {
      headers.delete(id);
      tx.objectStore(documents).delete(id);
      tx.objectStore(media).delete(range(id));
      tx.objectStore(chunks).delete(range(id));
      tx.commit?.();
    }
    if (revision) {
      const check = headers.get(id);
      check.onsuccess = () => {
        try {
          if (check.result?.revision !== revision) throw new Error(missing);
          drop();
        } catch (e) {
          abort(e);
        }
      };
    } else drop();
    return () => undefined;
  });
}

export async function removeDraft(draft: BrowserDraft) {
  if (!summary(draft)) throw new Error(missing);
  const release = await claim(draft.id);
  try {
    await clearDraft(draft.id, draft.revision);
  } finally {
    release?.();
  }
}

// If the page vanishes before its first media transfer finishes, preserve
// the edit and placeholders. Both writes are add-only: this can neither
// replace a finished document nor interfere with a later successful put.
export function reserveDraft(draft: BrowserDraft, project: Project) {
  return transaction([drafts, documents], "readwrite", (tx) => {
    tx.objectStore(drafts).add(draft);
    tx.objectStore(documents).add({ id: draft.id, revision: draft.revision, project });
    tx.commit?.();
    return () => undefined;
  });
}

let binaryMode = false;

function toTokens(keys: IDBValidKey[]) {
  return new Set(keys.map((key) => (key as string[])[1]));
}

// Only new source and thumbnail keys carry payloads. Editing a line of text
// never reads or re-clones blobs that already belong to this document.
export async function writeDraft(
  draft: BrowserDraft,
  project: Project,
  blobs: Map<string, Blob>,
  known: Set<string> | undefined,
  urgent: boolean,
  current: () => boolean,
) {
  const batch = new Map<string, BinaryFile>();
  function publish(existing?: Set<string>) {
    return transaction(stores, "readwrite", (tx, abort) => {
      const files = tx.objectStore(media);
      const parts = tx.objectStore(chunks);
      tx.objectStore(drafts).put(draft);
      tx.objectStore(documents).put({ id: draft.id, revision: draft.revision, project });
      function reconcile(keys: Set<string>) {
        let newBlobs = false;
        for (const token of keys) {
          if (blobs.has(token)) continue;
          files.delete([draft.id, token]);
          parts.delete(range(draft.id, token));
        }
        for (const [token, blob] of blobs) {
          if (keys.has(token)) continue;
          const prepared = batch.get(token);
          if (prepared) {
            files.put(prepared);
            parts.delete([draft.id, token, prepared.batch, -1]);
          } else {
            const bytes = blob instanceof File ? blob.slice(0, blob.size, blob.type) : blob;
            files.put({ draft: draft.id, token, blob: bytes } satisfies StoredFile);
            newBlobs = true;
          }
        }
        // WebKit can report a successful explicit commit even when an
        // asynchronous Blob put failed. Always let those writes auto-commit.
        if (urgent && !newBlobs) tx.commit?.();
      }
      if (existing) reconcile(existing);
      else if (urgent && !blobs.size) {
        files.delete(range(draft.id));
        parts.delete(range(draft.id));
        reconcile(new Set());
      } else {
        const request = files.getAllKeys(range(draft.id));
        request.onsuccess = () => {
          try {
            reconcile(toTokens(request.result));
          } catch (e) {
            abort(e);
          }
        };
      }
      return () => undefined;
    });
  }

  // On pagehide, a callback to read keys may never run. Flush metadata
  // synchronously when its media is known to be committed. New Blob puts
  // must wait for an active transaction: private WebKit can deadlock if a
  // failed Blob request arrives while it is still queued behind a writer.
  if (!binaryMode || !blobs.size) {
    try {
      const ready = urgent && known && [...blobs.keys()].every((key) => known.has(key));
      return await publish(ready ? known : undefined);
    } catch (error) {
      if (
        !blobs.size ||
        !(error instanceof DOMException) ||
        !["UnknownError", "DataCloneError", "NotSupportedError"].includes(error.name)
      )
        throw error;
      binaryMode = true;
    }
  }
  const existing =
    (urgent && known) ||
    (await transaction([media], "readonly", (tx) => {
      const keys = tx.objectStore(media).getAllKeys(range(draft.id));
      return () => toTokens(keys.result);
    }));
  try {
    for (const [token, blob] of blobs) {
      if (existing.has(token)) continue;
      const file: BinaryFile = {
        draft: draft.id,
        token,
        binary: true,
        type: blob.type,
        size: blob.size,
        batch: draft.revision,
      };
      batch.set(token, file);
      await stage(file, blob, current);
    }
    if (!current()) throw new Error("这份草稿已过期。");
    await publish(existing);
  } catch (e) {
    if (batch.size) await cleanup([...batch.values()]).catch(() => {});
    throw e;
  }
}
