import { chunks, claim, media, range, transaction } from "./browserRecoveryDatabase";

// Some private WebKit stores accept ArrayBuffers but reject every Blob.
// Stage bounded pieces outside the publication transaction. The document
// continues to reference the last good generation until all pieces exist.
const size = 4 * 1024 * 1024;
const damaged = "草稿中的本地素材不完整，无法恢复。";
interface Batch {
  draft: string;
  token: string;
  batch: string;
}
export interface BinaryFile extends Batch {
  binary: true;
  type: string;
  size: number;
}
type Pending = Batch & { offset: -1; pending: 1; since: number };

export async function stage(file: BinaryFile, blob: Blob, current: () => boolean) {
  const { draft, token, batch } = file;
  for (let offset = 0; offset < blob.size; offset += size) {
    const bytes = await blob.slice(offset, offset + size).arrayBuffer();
    if (!current()) throw new Error("这份草稿已过期。");
    await transaction([chunks], "readwrite", (tx) => {
      const store = tx.objectStore(chunks);
      if (!offset)
        store.put({ draft, token, batch, offset: -1, pending: 1, since: Date.now() } satisfies Pending);
      store.put({ draft, token, batch, offset, bytes });
      return () => undefined;
    });
  }
}

export function readBinary(file: BinaryFile) {
  const { draft, token, batch } = file;
  if (
    file.binary !== true ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    typeof file.type !== "string" ||
    typeof batch !== "string" ||
    !/^[\w-]{1,96}$/.test(batch)
  )
    throw new Error(damaged);
  return transaction([chunks], "readonly", (tx, abort) => {
    const parts: Blob[] = [];
    let total = 0;
    const cursor = tx.objectStore(chunks).openCursor(range(draft, token, batch));
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      try {
        const { bytes, offset } = row.value;
        if (
          offset !== total ||
          !(bytes instanceof ArrayBuffer) ||
          !bytes.byteLength ||
          bytes.byteLength !== Math.min(size, file.size - offset)
        )
          throw new Error(damaged);
        parts.push(new Blob([bytes]));
        total += bytes.byteLength;
        row.continue();
      } catch (e) {
        abort(e);
      }
    };
    return () => {
      if (total !== file.size) throw new Error(damaged);
      return new Blob(parts, { type: file.type });
    };
  });
}

export function cleanup(rows: Batch[]) {
  return transaction([chunks, media], "readwrite", (tx, abort) => {
    for (const { draft, token, batch } of rows) {
      const check = tx.objectStore(media).get([draft, token]);
      check.onsuccess = () => {
        try {
          if (check.result?.batch !== batch) tx.objectStore(chunks).delete(range(draft, token, batch));
        } catch (e) {
          abort(e);
        }
      };
    }
    return () => undefined;
  });
}

let swept = false;
export async function sweep() {
  if (swept) return;
  swept = true;
  const pending = await transaction([chunks], "readonly", (tx) => {
    const request = tx.objectStore(chunks).index("pending").getAll(1);
    return () => request.result as Pending[];
  });
  // A killed tab may leave unpublished pieces. Protect active writers and
  // recheck the committed generation before deleting even an abandoned batch.
  for (const item of pending) {
    if (![item.draft, item.token, item.batch].every((s) => typeof s === "string")) continue;
    try {
      const release = await claim(item.draft);
      try {
        if (release || item.since < Date.now() - 86_400_000) await cleanup([item]);
      } finally {
        release?.();
      }
    } catch {
      /* Another tab owns this draft. */
    }
  }
}
