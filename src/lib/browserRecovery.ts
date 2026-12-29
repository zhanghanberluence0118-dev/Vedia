import type { Asset, AssetKind, Project } from "../types/vedia";
import { getBrowserBlob, registerBrowserBlob, releaseBrowserBlobs } from "./browserMedia";
import { exampleFiles, examplePath } from "./example";
import { validateProject } from "./projectValidation";
import { uid } from "./time";
import { connectionGeneration } from "./browserRecoveryDatabase";
import {
  claim,
  clearDraft,
  readDraft,
  removeDraft,
  reserveDraft,
  storedBlob,
  validToken,
  writeDraft,
  type BrowserDraft,
  type StoredFile,
} from "./browserRecoveryStore";

const local = "stored:";
const sample = "sample:";
const invalid = "草稿中的素材记录缺失或无效，请保留草稿并检查原文件。";

function offline(asset: Asset) {
  if (!asset.source_path.startsWith("offline:")) return false;
  if (
    asset.thumbnail_path !== null ||
    asset.source_path !== "offline://asset/" + encodeURIComponent(asset.id)
  )
    throw new Error(invalid);
  return true;
}

// Persistent documents refer exclusively to per-session keys, the published
// sample catalog, or an explicit offline placeholder. Never fetch a URL.
function snapshot(project: Project, tokens: WeakMap<Blob, string>) {
  validateProject(project);
  const blobs = new Map<string, Blob>();
  function store(url: string) {
    const blob = getBrowserBlob(url);
    if (!blob?.size) throw new Error(invalid);
    let token = tokens.get(blob);
    if (!token) {
      token = uid();
      tokens.set(blob, token);
    }
    blobs.set(token, blob);
    return local + token;
  }
  const assets = project.assets.map((asset) => {
    if (offline(asset)) return asset;
    const path = examplePath(asset.source_path);
    if (path) return { ...asset, source_path: sample + path, thumbnail_path: null };
    return {
      ...asset,
      source_path: store(asset.source_path),
      thumbnail_path: asset.thumbnail_path ? store(asset.thumbnail_path) : null,
    };
  });
  return { copy: { ...project, assets }, blobs };
}

const changes = "vedia-recovery-changes";
export function notifyDrafts() {
  try {
    const channel = new BroadcastChannel(changes);
    channel.postMessage("changed");
    channel.close();
  } catch {
    /* Refresh on focus if cross-tab notification is unavailable. */
  }
}

export function watchDrafts(refresh: () => void) {
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel(changes);
    channel.onmessage = () => refresh();
  } catch {
    /* Some file origins isolate all communication and storage. */
  }
  window.addEventListener("focus", refresh);
  window.addEventListener("pageshow", refresh);
  return () => {
    channel?.close();
    window.removeEventListener("focus", refresh);
    window.removeEventListener("pageshow", refresh);
  };
}

export class BrowserSession {
  private readonly tokens = new WeakMap<Blob, string>();
  private lock?: Promise<(() => void) | undefined>;
  private exclusive: boolean;
  private storage = connectionGeneration();
  private known: Set<string> | undefined = new Set();
  private sequence = 0;
  private generation = 0;
  private transfer?: Promise<void>;
  private fresh: boolean;

  constructor(
    readonly id = uid(),
    release?: () => void,
    private original?: BrowserDraft,
  ) {
    if (release) this.lock = Promise.resolve(release);
    this.exclusive = !!release;
    this.fresh = !release && !original;
  }

  remember(token: string, blob: Blob) {
    this.tokens.set(blob, token);
    if (!this.original) this.known?.add(token);
  }

  begin() {
    // Newly created sessions always use fresh IDs. A restored session only
    // reuses a key when it already holds the corresponding exclusive lock.
    if (this.lock) return;
    const lock = claim(this.id).catch(() => undefined);
    this.lock = lock;
    void lock.then((release) => {
      if (this.lock === lock) this.exclusive = !!release;
    });
  }

  close() {
    void this.lock?.then((release) => {
      release?.();
      notifyDrafts();
    });
    this.lock = undefined;
    this.exclusive = false;
  }

  private async retireOriginal() {
    if (!this.original) return;
    const old = this.original;
    this.original = undefined;
    // Browsers without Web Locks fork on recovery. Do not delete a revision
    // another tab has since changed, even after this copy has been saved.
    await removeDraft(old).catch(() => {});
    notifyDrafts();
  }

  private async preserveEdit(draft: BrowserDraft, copy: Project) {
    const assets = copy.assets.map((asset) =>
      asset.source_path.startsWith(local)
        ? {
            ...asset,
            source_path: "offline://asset/" + encodeURIComponent(asset.id),
            thumbnail_path: null,
          }
        : asset,
    );
    await reserveDraft({ ...draft, revision: uid() }, { ...copy, assets });
  }

  async save(project: Project, timestamp: number, urgent: boolean) {
    const { copy, blobs } = snapshot(project, this.tokens);
    const draft: BrowserDraft = {
      browser: true,
      id: this.id,
      revision: uid(),
      timestamp,
      project: { name: project.name, episodes: { length: project.episodes.length } },
    };
    const request = ++this.sequence;

    // Continuous typing during a long import must not restart the transfer
    // from its first byte on every autosave. Finish that generation, then
    // persist only the newest waiting edit. Clear invalidates both.
    if (this.transfer) {
      await this.transfer.catch(() => {});
      if (this.sequence !== request) return;
    }
    if (this.storage !== connectionGeneration()) {
      this.storage = connectionGeneration();
      this.fresh = true;
      this.known = undefined;
    }
    // Queue the first reservation *before* any Blob request. A browser
    // closing during such a request might never run its failure callback,
    // or any transaction waiting behind it, even if pagehide fires.
    if (this.fresh && blobs.size) void this.preserveEdit(draft, copy).catch(() => {});
    this.fresh = false;
    const known = this.known;
    const changesMedia =
      !known || known.size !== blobs.size || [...blobs.keys()].some((key) => !known.has(key));
    const generation = this.generation;
    const current = () => generation === this.generation && (changesMedia || request === this.sequence);
    // Without a lease another page may already have removed this row.
    // Recheck its media keys even on an urgent save.
    const operation = writeDraft(
      draft,
      copy,
      blobs,
      this.exclusive ? known : undefined,
      urgent,
      current,
    );
    if (changesMedia) {
      this.transfer = operation;
      this.known = undefined;
    }
    try {
      await operation;
    } finally {
      if (this.transfer === operation) this.transfer = undefined;
    }
    if (!current()) return;
    this.known = new Set(blobs.keys());
    await this.retireOriginal();
  }

  async clear() {
    const request = ++this.sequence;
    ++this.generation;
    this.transfer = undefined;
    this.fresh = true;
    this.known = undefined;
    await clearDraft(this.id);
    if (request === this.sequence) this.known = new Set();
    await this.retireOriginal();
  }
}

type Staged = { session: BrowserSession; existing?: Project };
const staged = new WeakMap<BrowserDraft, Staged>();
const loading = new WeakSet<BrowserDraft>();

export function startBrowserSession(draft?: BrowserDraft): Staged {
  if (!draft) return { session: new BrowserSession() };
  const ready = staged.get(draft);
  if (!ready) throw new Error("请重新选择要恢复的草稿。");
  staged.delete(draft);
  return ready;
}

async function resolveFiles(
  draft: BrowserDraft,
  project: Project,
  files: StoredFile[],
  session: BrowserSession,
  created: string[],
) {
  const available = new Map<string, StoredFile>();
  for (const file of files) {
    if (!file || file.draft !== draft.id || !validToken(file.token)) throw new Error(invalid);
    available.set(local + file.token, file);
  }

  const required = new Map<string, { kind: AssetKind; name: string; file: StoredFile }>();
  function request(ref: string, kind: AssetKind, name: string) {
    const file = available.get(ref);
    const prior = required.get(ref);
    if (!file || (prior && prior.kind !== kind)) throw new Error(invalid);
    required.set(ref, { kind, name, file });
  }
  for (const asset of project.assets) {
    if (offline(asset)) continue;
    if (asset.source_path.startsWith(sample)) {
      if (asset.thumbnail_path !== null) throw new Error(invalid);
      continue;
    }
    request(asset.source_path, asset.kind, asset.file_name);
    if (asset.thumbnail_path) request(asset.thumbnail_path, "image", "缩略图");
  }

  // Treat even our own database as input. A forged MIME type or a playlist
  // must not reach an image or media element as an executable object URL.
  const checked = new Map<string, Blob>();
  if (required.size) {
    const { mediaSource } = await import("./browserMediaProbe");
    const entries = Array.from(required.entries());
    for (let i = 0; i < entries.length; i += 4) {
      await Promise.all(
        entries.slice(i, i + 4).map(async ([ref, { file, name, kind }]) => {
          const blob = await storedBlob(file);
          if (!(blob instanceof Blob) || !blob.size) throw new Error(invalid);
          checked.set(ref, await mediaSource(new File([blob], name, { type: blob.type }), kind));
        }),
      );
    }
  }

  const urls = new Map<string, string>();
  function url(ref: string) {
    const known = urls.get(ref);
    if (known) return known;
    const blob = checked.get(ref)!;
    const next = registerBrowserBlob(blob);
    created.push(next);
    session.remember(ref.slice(local.length), blob);
    urls.set(ref, next);
    return next;
  }
  for (const asset of project.assets) {
    if (offline(asset)) continue;
    if (asset.source_path.startsWith(sample)) {
      const paths = await exampleFiles({
        ...asset,
        source_path: asset.source_path.slice(sample.length),
      });
      if (!paths) throw new Error(invalid);
      Object.assign(asset, paths);
    } else {
      asset.source_path = url(asset.source_path);
      if (asset.thumbnail_path) asset.thumbnail_path = url(asset.thumbnail_path);
    }
  }
}

export async function restoreBrowserDraft(draft: BrowserDraft) {
  if (loading.has(draft) || staged.has(draft) || !validToken(draft.id))
    throw new Error("请重新选择要恢复的草稿。");
  loading.add(draft);
  let unlock: (() => void) | undefined;
  const created: string[] = [];
  try {
    unlock = await claim(draft.id);
    const { project, files } = await readDraft(draft);
    validateProject(project);
    if (
      project.name !== draft.project.name ||
      project.episodes.length !== draft.project.episodes.length
    )
      throw new Error("草稿目录与内容不符，请重新选择。");
    const session = unlock
      ? new BrowserSession(draft.id, unlock)
      : new BrowserSession(uid(), undefined, draft);
    await resolveFiles(draft, project, files, session, created);
    const pending: Staged = { session, existing: unlock ? project : undefined };
    staged.set(draft, pending);
    return {
      project,
      release() {
        if (staged.get(draft) !== pending) return;
        staged.delete(draft);
        releaseBrowserBlobs(created);
        session.close();
      },
    };
  } catch (error) {
    releaseBrowserBlobs(created);
    unlock?.();
    throw error;
  } finally {
    loading.delete(draft);
  }
}
