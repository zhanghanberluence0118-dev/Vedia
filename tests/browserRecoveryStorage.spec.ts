import { expect, test, type Page } from "@playwright/test";
import type { BrowserDraft } from "../src/lib/browserRecoveryStore";
import type { Project } from "../src/types/vedia";

async function open(page: Page) {
  await page.goto("/");
  await page.getByLabel("工程名称").waitFor();
}

const available = (page: Page): Promise<BrowserDraft[]> =>
  page.evaluate(async () => {
    const { listDrafts } = await import("/src/lib/browserRecoveryStore.ts");
    return listDrafts();
  });

test("不同标签可同时剪同一工程，活跃副本不能恢复、不能删除，取消后可立即重试", async ({
  page,
  context,
}) => {
  await open(page);
  const other = await context.newPage();
  await open(other);
  const project = await page.evaluate(async () => {
    const { blankProject } = await import("/src/store/useWorkbenchStore.ts");
    return blankProject();
  });
  const start = (tab: Page, title: string) =>
    tab.evaluate(
      async ({ project, title }) => {
        const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
        useWorkbenchStore.getState().loadProject({ ...project, name: title }, null, true);
        await new Promise(requestAnimationFrame);
        window.dispatchEvent(new Event("pagehide"));
      },
      { project, title },
    );
  await Promise.all([start(page, "第一份"), start(other, "第二份")]);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { transaction, drafts } = await import("/src/lib/browserRecoveryDatabase.ts");
        return transaction([drafts], "readonly", (tx: IDBTransaction) => {
          const rows = tx.objectStore(drafts).count();
          return () => rows.result;
        });
      }),
    )
    .toBe(2);
  expect(await available(page)).toHaveLength(0);
  await other.close();
  await expect.poll(async () => (await available(page)).map((d) => d.project.name)).toEqual(["第二份"]);
  const [draft] = await available(page);
  const viewer = await context.newPage();
  await open(viewer);
  const claim = (tab: Page) =>
    tab.evaluate(async (d) => {
      const { restoreDraft } = await import("/src/lib/recovery.ts");
      try {
        const pending = await restoreDraft(d);
        Object.assign(window, { release: pending.release });
        return pending.project.name;
      } catch (error) {
        return String(error);
      }
    }, draft);
  const results = await Promise.all([claim(page), claim(viewer)]);
  expect(results.filter((text) => text === "第二份")).toHaveLength(1);
  const [owner, blocked] = results[0] === "第二份" ? [page, viewer] : [viewer, page];
  expect(results.join(" ")).toContain("另一页");
  expect(
    await blocked.evaluate(async (d) => {
      const { removeDraft } = await import("/src/lib/browserRecoveryStore.ts");
      return removeDraft(d).then(
        () => false,
        () => true,
      );
    }, draft),
  ).toBe(true);
  await owner.evaluate(() => {
    (window as any).release();
    (window as any).release();
  });
  expect(await claim(owner)).toBe("第二份");
  await owner.evaluate(() => (window as any).release());
  await expect.poll(() => available(blocked)).toHaveLength(1);
});

test("无 Web Locks 时恢复副本独立写入，旧版本的确认删除不能抹去新修订", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
  await open(page);
  const result = await page.evaluate(async () => {
    const { blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { BrowserSession, startBrowserSession } = await import("/src/lib/browserRecovery.ts");
    const { restoreDraft } = await import("/src/lib/recovery.ts");
    const { listDrafts, removeDraft } = await import("/src/lib/browserRecoveryStore.ts");
    const older = new BrowserSession();
    const project = blankProject();
    await older.save({ ...project, name: "旧" }, Date.now(), false);
    const [draft] = await listDrafts();
    const recovered = await restoreDraft(draft);
    const adopted = startBrowserSession(draft).session;
    await older.save({ ...project, name: "更新" }, Date.now(), false);
    await adopted.save({ ...recovered.project, name: "分支" }, Date.now(), false);
    const changed = await removeDraft(draft).then(
      () => false,
      () => true,
    );
    const stale = await restoreDraft(draft).then(
      () => false,
      () => true,
    );
    const names = (await listDrafts()).map((d: BrowserDraft) => d.project.name).sort();
    await adopted.clear();
    return {
      forked: adopted.id !== older.id,
      changed,
      stale,
      names,
      left: (await listDrafts()).map((d: BrowserDraft) => d.project.name),
    };
  });
  expect(result).toEqual({
    forked: true,
    changed: true,
    stale: true,
    names: ["分支", "更新"],
    left: ["更新"],
  });
});

test("同源篡改、旧环境数据、伪装播放列表与越界示例路径均不能变成媒体请求", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const { blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { restoreDraft } = await import("/src/lib/recovery.ts");
    const { listDrafts } = await import("/src/lib/browserRecoveryStore.ts");
    const { stores, transaction, drafts, documents, media, chunks } =
      await import("/src/lib/browserRecoveryDatabase.ts");
    const remote = "https://invalid.example/foreign";
    const project: Project = blankProject();
    const asset = {
      id: "图 / 1",
      file_name: "封面.png",
      source_path: remote,
      thumbnail_path: null,
      kind: "image" as const,
      duration_us: 3_000_000,
      width: 100,
      height: 100,
      has_audio: false,
    };
    project.assets.push(asset);
    const id = "tampered",
      revision = "A1",
      token = "bogus";
    const header = {
      id,
      browser: true,
      timestamp: Date.now(),
      revision,
      project: { name: project.name, episodes: { length: 1 } },
    };
    const bytes = new TextEncoder().encode("#EXTM3U\n#EXTINF:10,\n" + remote);
    await transaction(stores, "readwrite", (tx: IDBTransaction) => {
      tx.objectStore(drafts).put(header);
      tx.objectStore(drafts).put({ ...header, id: "broken", timestamp: Infinity });
      tx.objectStore(media).put({
        draft: id,
        token,
        binary: true,
        type: "image/png",
        batch: revision,
        size: bytes.length,
      });
      tx.objectStore(chunks).put({ draft: id, token, batch: revision, offset: 0, bytes: bytes.buffer });
      return () => undefined;
    });
    const visible = await listDrafts();
    let fetches = 0,
      urls = 0;
    const fetch = window.fetch,
      create = URL.createObjectURL;
    window.fetch = () => {
      fetches++;
      return Promise.reject(Error("禁止读取"));
    };
    URL.createObjectURL = () => {
      urls++;
      return "blob:unexpected";
    };
    try {
      const reject = (d: unknown) =>
        restoreDraft(d).then(
          (pending: { release: () => void }) => {
            pending.release();
            return false;
          },
          () => true,
        );
      const native = await reject({ id, timestamp: header.timestamp, project });
      const placeholder = "offline://asset/" + encodeURIComponent(asset.id);
      const paths = [
        remote,
        "/other-project/content",
        "file:///home/image.png",
        "data:image/svg+xml,example",
        "blob:null/dead",
        "offline://asset/other",
        "sample:late-tide/media/../../file.png",
        "stored:missing",
        "stored:" + token,
        placeholder,
      ];
      const refused = [];
      for (const source_path of paths) {
        await transaction([documents], "readwrite", (tx: IDBTransaction) => {
          tx.objectStore(documents).put({
            id,
            revision,
            project: { ...project, assets: [{ ...asset, source_path }] },
          });
          return () => undefined;
        });
        refused.push(await reject(header));
      }
      const pending = await restoreDraft(header);
      const preserved = pending.project.assets[0].source_path === placeholder;
      pending.release();
      return { count: visible.length, native, refused, preserved, fetches, urls };
    } finally {
      window.fetch = fetch;
      URL.createObjectURL = create;
    }
  });
  expect(result).toEqual({
    count: 1,
    native: true,
    refused: [...Array(9).fill(true), false],
    preserved: true,
    fetches: 0,
    urls: 0,
  });
});

test("分块暂存不整段读入，空间不足保住上次完整副本，取消恢复释放 URL 和锁", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const { blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { BrowserSession } = await import("/src/lib/browserRecovery.ts");
    const { restoreDraft } = await import("/src/lib/recovery.ts");
    const { registerBrowserBlob, getBrowserBlob, releaseBrowserBlobs } =
      await import("/src/lib/browserMedia.ts");
    const { listDrafts } = await import("/src/lib/browserRecoveryStore.ts");
    const { stores, transaction, media, chunks } = await import("/src/lib/browserRecoveryDatabase.ts");
    const png = await new Promise<Blob>((resolve) =>
      document.createElement("canvas").toBlob((blob) => resolve(blob!)),
    );
    const large = new Blob([png, new Uint8Array(9 * 1024 * 1024), new Uint8Array([47])], {
      type: "image/png",
    });
    const sources = [registerBrowserBlob(large), registerBrowserBlob(png)];
    const project: Project = blankProject();
    function edit(index: number) {
      const url = sources[index];
      return {
        ...project,
        name: "修订" + index,
        assets: [
          {
            id: "still",
            kind: "image",
            source_path: url,
            thumbnail_path: url,
            file_name: "图.png",
            width: 300,
            height: 150,
            has_audio: false,
            duration_us: 3_000_000,
          },
        ],
      };
    }
    const session = new BrowserSession();
    const put = IDBObjectStore.prototype.put,
      read = Blob.prototype.arrayBuffer;
    let bytes = 0,
      max = 0,
      fail = false;
    Blob.prototype.arrayBuffer = function () {
      bytes += this.size;
      max = Math.max(max, this.size);
      return read.call(this);
    };
    IDBObjectStore.prototype.put = function (value, ...rest) {
      if (this.name === media && value.blob)
        throw new DOMException("No Blob support", "DataCloneError");
      if (this.name === media && fail) throw new DOMException("Full", "QuotaExceededError");
      return put.call(this, value, ...rest);
    };
    // Updates arriving during the first transfer share it. Only the latest
    // waiting edit should survive, without restarting the payload read.
    await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        session.save({ ...edit(0), name: "编辑" + i }, Date.now(), i === 11),
      ),
    );
    const [complete] = await listDrafts();
    const initial = bytes;
    await session.save(edit(0), Date.now(), false);
    const repeated = bytes - initial;
    const [first] = await listDrafts();
    fail = true;
    const quota = await session.save(edit(1), Date.now(), false).then(
      () => false,
      (e: DOMException) => e.name === "QuotaExceededError",
    );
    fail = false;
    const [survived] = await listDrafts();
    const count = () =>
      transaction(stores, "readonly", (tx: IDBTransaction) => {
        const files = tx.objectStore(media).count(),
          parts = tx.objectStore(chunks).count();
        return () => [files.result, parts.result];
      });
    const retained = await count();
    const candidate = await restoreDraft(survived);
    const asset = candidate.project.assets[0],
      blob = getBrowserBlob(asset.source_path);
    const last = new Uint8Array(await blob.slice(-1).arrayBuffer())[0];
    candidate.release();
    const released = !getBrowserBlob(asset.source_path);
    await session.save(edit(1), Date.now(), false);
    const replaced = await count();
    await session.clear();
    releaseBrowserBlobs(sources);
    return {
      initial,
      latest: complete.project.name,
      size: large.size,
      repeated,
      max,
      quota,
      same: survived.revision === first.revision,
      retained,
      bytes: blob.size,
      last,
      shared: asset.thumbnail_path === asset.source_path,
      released,
      replaced,
      empty: await count(),
    };
  });
  expect(result).toMatchObject({
    initial: result.size,
    latest: "编辑11",
    bytes: result.size,
    repeated: 0,
    quota: true,
    same: true,
    retained: [1, 3],
    last: 47,
    shared: true,
    released: true,
    replaced: [1, 1],
    empty: [0, 0],
  });
  expect(result.max).toBeLessThanOrEqual(4 * 1024 * 1024);
});

test("传输未结束时只保留剪辑与离线引用，放弃修改后迟到的分块不能重建草稿", async ({ page }) => {
  await open(page);
  const state = await page.evaluate(async () => {
    const { blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { BrowserSession } = await import("/src/lib/browserRecovery.ts");
    const { restoreDraft } = await import("/src/lib/recovery.ts");
    const { registerBrowserBlob, releaseBrowserBlobs } = await import("/src/lib/browserMedia.ts");
    const { listDrafts } = await import("/src/lib/browserRecoveryStore.ts");
    const { stores, transaction } = await import("/src/lib/browserRecoveryDatabase.ts");
    const png = await new Promise<Blob>((resolve) =>
      document.createElement("canvas").toBlob((blob) => resolve(blob!)),
    );
    const source = registerBrowserBlob(
      new Blob([png, new Uint8Array(5 * 1024 * 1024)], { type: "image/png" }),
    );
    const project: Project = blankProject();
    const id = "图片/1";
    project.assets.push({
      id,
      kind: "image",
      source_path: source,
      thumbnail_path: source,
      file_name: "图.png",
      width: 300,
      height: 150,
      has_audio: false,
      duration_us: 3_000_000,
    });
    const put = IDBObjectStore.prototype.put,
      read = Blob.prototype.arrayBuffer;
    let resume!: () => void, paused!: () => void;
    const stop = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      paused = resolve;
    });
    IDBObjectStore.prototype.put = function (value, ...rest) {
      if (this.name === "media" && value.blob)
        throw new DOMException("No Blob support", "DataCloneError");
      return put.call(this, value, ...rest);
    };
    Blob.prototype.arrayBuffer = async function () {
      if (this.size > 1_000_000 && this.size < 4 * 1024 * 1024) {
        paused();
        await stop;
      }
      return read.call(this);
    };
    const session = new BrowserSession();
    const pending = session.save(project, Date.now(), false).catch(() => {});
    await wait;
    const [draft] = await listDrafts();
    const copy = await restoreDraft(draft);
    const offline = copy.project.assets[0];
    copy.release();
    await session.clear();
    resume();
    await pending;
    releaseBrowserBlobs([source]);
    const counts = await transaction(stores, "readonly", (tx: IDBTransaction) => {
      const requests = stores.map((name: string) => tx.objectStore(name).count());
      return () => requests.map((r: IDBRequest) => r.result);
    });
    return {
      offline:
        offline.source_path === "offline://asset/" + encodeURIComponent(id) &&
        offline.thumbnail_path === null,
      counts,
    };
  });
  expect(state).toEqual({ offline: true, counts: [0, 0, 0, 0] });
});

test("清空本机存储或另一页移除副本后，紧急保存会重新核实并补回媒体", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async () => {
    const { blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { BrowserSession } = await import("/src/lib/browserRecovery.ts");
    const { listDrafts, removeDraft } = await import("/src/lib/browserRecoveryStore.ts");
    const { restoreDraft } = await import("/src/lib/recovery.ts");
    const { registerBrowserBlob, getBrowserBlob, releaseBrowserBlobs } =
      await import("/src/lib/browserMedia.ts");
    const blob = await new Promise<Blob>((resolve) =>
      document.createElement("canvas").toBlob((x) => resolve(x!)),
    );
    const url = registerBrowserBlob(blob),
      project: Project = blankProject();
    project.assets.push({
      id: "frame",
      kind: "image",
      file_name: "图.png",
      duration_us: 3_000_000,
      width: 300,
      height: 150,
      has_audio: false,
      source_path: url,
      thumbnail_path: url,
    });
    const restored: boolean[] = [];
    for (const scenario of ["eviction", "removal"]) {
      if (scenario === "removal") Object.defineProperty(navigator, "locks", { value: undefined });
      const session = new BrowserSession();
      session.begin();
      await session.save(project, Date.now(), false);
      if (scenario === "eviction") {
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase("vedia-browser-recovery");
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
        await listDrafts();
      } else {
        await removeDraft((await listDrafts())[0]);
      }
      await session.save({ ...project, name: "继续剪辑" }, Date.now(), true);
      session.close();
      const [draft] = await listDrafts();
      const pending = await restoreDraft(draft);
      restored.push(getBrowserBlob(pending.project.assets[0].source_path)?.size === blob.size);
      pending.release();
      await removeDraft(draft);
    }
    releaseBrowserBlobs([url]);
    return restored;
  });
  expect(result).toEqual([true, true]);
});
