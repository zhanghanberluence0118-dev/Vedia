import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.locator(".viewer-canvas[data-shot-drop]").waitFor();
});

test("同一文件重复加入只生成一次封面，每个版本仍能独立重连和撤销", async ({ page }) => {
  const trace = await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { importBrowserFiles, getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const { packPortable, unpackPortable } = await import("/src/lib/portable.ts");
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    // Also cover a platform that omits the MIME type. The registered source
    // can then be a typed slice while its original File identity is stable.
    const file = new File([blob], "原件.png");
    let posters = 0;
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      posters++;
      return encode.apply(this, args);
    };
    const progress: number[] = [];
    const batch = await importBrowserFiles([file, file, file], {
      signal: new AbortController().signal,
      onProgress: (n) => progress.push(n),
    });
    const state = store.getState;
    const id = state().selectedShotId!;
    state().attachAssetsToShot(id, "picture", batch);
    const more = await importBrowserFiles([file]);
    state().attachAssetsToShot(id, "picture", more);
    const project = state().project;
    const archive = await unpackPortable(await packPortable(project, getBrowserBlob));
    const paths = project.assets.map((a) => a.source_path);
    const thumbnail = batch[0].thumbnail_path!;
    const encoded = posters;
    const takeIds = archive.project.episodes[0].scenes[0].shots[0].picture_takes.map((t) => t.asset_id);
    state().relinkAsset(batch[0].id, { ...batch[0], file_name: "仅第一版.png" });
    const names = state().project.assets.map((a) => a.file_name);
    state().undo();
    state().loadProject(blankProject(), null);
    await new Promise((done) => setTimeout(done, 0));
    const freed = !getBrowserBlob(paths[0]) && !getBrowserBlob(thumbnail);
    const [fresh] = await importBrowserFiles([file]);
    return {
      names,
      encoded,
      progress,
      freed,
      fresh: posters === 2 && fresh.source_path !== paths[0] && fresh.thumbnail_path !== thumbnail,
      inArchive: archive.files.size,
      versions: new Set(takeIds).size,
      originals: new Set(paths).size,
      posters: new Set(project.assets.map((a) => a.thumbnail_path)).size,
    };
  });
  expect(trace).toEqual({
    names: ["仅第一版.png", "原件.png", "原件.png", "原件.png"],
    progress: [0, 1, 2, 3],
    encoded: 1,
    inArchive: 2,
    versions: 4,
    originals: 1,
    posters: 1,
    freed: true,
    fresh: true,
  });
});

test("同名同时间同体积的不同文件拖入后仍按真实画面区分", async ({ page }) => {
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    const ctx = canvas.getContext("2d")!;
    async function paint(color: string) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!)));
    }
    const frames = [await paint("#00ff00"), await paint("#ff00ff")];
    const size = Math.max(...frames.map((blob) => blob.size));
    const [a, b] = frames.map(
      (blob) =>
        new File([blob, new Uint8Array(size - blob.size)], "same.png", {
          type: "image/png",
          lastModified: 1_600_000_000_000,
        }),
    );
    const data = new DataTransfer();
    for (const file of [a, b, a]) data.items.add(file);
    document
      .querySelector(".viewer-canvas")!
      .dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await expect(page.getByRole("button", { name: "画面 (3)" })).toBeVisible();
  const result = await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const { assets } = store.getState().project;
    const colors = await Promise.all(
      assets.map(async (a) => {
        const image = new Image();
        image.src = a.thumbnail_path!;
        await image.decode();
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(1, 1, 1, 1).data[1] > 200;
      }),
    );
    return {
      colors,
      originals: new Set(assets.map((a) => a.source_path)).size,
      posters: new Set(assets.map((a) => a.thumbnail_path)).size,
    };
  });
  expect(result).toEqual({ colors: [true, false, true], originals: 2, posters: 2 });
});

test("复用原件后取消只释放新素材，历史清空时保留借用至导入退出", async ({ page }) => {
  const trace = await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { importBrowserFiles, getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const canvas = document.createElement("canvas");
    canvas.width = 520;
    const blob = await new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!)));
    const first = new File([blob], "A.png");
    const next = new File([blob], "B.png");
    const state = store.getState;
    const [asset] = await importBrowserFiles([first]);
    state().attachAssetsToShot(state().selectedShotId!, "picture", [asset]);
    const held = () =>
      [asset.source_path, asset.thumbnail_path!].filter((u) => getBrowserBlob(u)).length;
    const tick = () => new Promise((done) => setTimeout(done, 0));
    const pending: string[] = [];
    const create = URL.createObjectURL;
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      pending.push(url);
      return url;
    };
    const trace: number[] = [];
    for (const clear of [false, true]) {
      let begin!: () => void;
      const encoding = new Promise<void>((done) => {
        begin = done;
      });
      HTMLCanvasElement.prototype.toBlob = () => begin();
      const controller = new AbortController();
      const handoff = importBrowserFiles([first, next], { signal: controller.signal });
      await encoding;
      if (clear) state().loadProject(blankProject(), null);
      await tick();
      trace.push(held());
      controller.abort();
      trace.push((await handoff).length);
      await tick();
      trace.push(held());
    }
    return { trace, pending: pending.length, clear: pending.every((u) => !getBrowserBlob(u)) };
  });
  expect(trace).toEqual({ trace: [2, 0, 2, 2, 0, 0], pending: 2, clear: true });
});
