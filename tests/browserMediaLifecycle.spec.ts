import { expect, test } from "@playwright/test";

test("对象 URL 归当前工程、剪辑方案和历史共同持有，不回收仍在恢复或外部创建的 URL", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("[data-shot-drop]").first().waitFor();
  const trace = await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { registerBrowserBlob, releaseBrowserBlobs, getBrowserBlob } =
      await import("/src/lib/browserMedia.ts");
    const image = await new Promise<Blob>((resolve) =>
      document.createElement("canvas").toBlob((blob) => resolve(blob!)),
    );
    const pending = registerBrowserBlob(image),
      foreign = URL.createObjectURL(image);
    const source = registerBrowserBlob(image),
      thumbnail = registerBrowserBlob(image);
    const get = store.getState;
    const id = get().selectedShotId!;
    get().attachAssetsToShot(id, "picture", [
      {
        id: "shot-source",
        source_path: source,
        thumbnail_path: thumbnail,
        file_name: "封面.png",
        kind: "image",
        has_audio: false,
        duration_us: 3_000_000,
        width: 300,
        height: 150,
      },
    ]);
    const cut = get().saveCut("保留封面");
    const shot = () => get().project.episodes[0].scenes[0].shots[0];
    get().deleteTake(id, "picture", shot().picture_takes[0].id);
    // Clear history. Only an inactive episode cut still refers to this take.
    get().loadProject(structuredClone(get().project), null);
    const collect = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    await collect();
    const restored = [source, thumbnail, pending].map((url) => getBrowserBlob(url) === image);
    get().restoreCut(cut);
    const restoredId = shot().picture_takes[0].asset_id;
    const paths = [source];
    for (let i = 0; i < 45; i++) {
      const url = registerBrowserBlob(image);
      paths.push(url);
      get().relinkAsset("shot-source", { ...get().project.assets[0], source_path: url });
    }
    await collect();
    const retained = paths.filter((url) => getBrowserBlob(url));
    const depth = get().undoStack.length;
    get().undo();
    await collect();
    const keptForUndo = !!getBrowserBlob(paths[45]) && !!getBrowserBlob(thumbnail);
    get().redo();
    const latest = get().project.assets[0].source_path === paths[45];
    get().loadProject(blankProject(), null);
    await collect();
    const dropped = [...paths, thumbnail].every((url) => !getBrowserBlob(url));
    const staged = !!getBrowserBlob(pending);
    releaseBrowserBlobs([pending, foreign, pending]);
    const check = new Image();
    check.src = foreign;
    await check.decode();
    URL.revokeObjectURL(foreign);
    return {
      restored,
      restoredId,
      depth,
      retained: retained.length,
      oldest: paths.indexOf(retained[0]),
      keptForUndo,
      latest,
      dropped,
      staged,
      explicitRelease: !getBrowserBlob(pending),
      foreign: check.naturalWidth,
    };
  });
  expect(trace).toEqual({
    restored: [true, true, true],
    restoredId: "shot-source",
    depth: 40,
    retained: 41,
    oldest: 5,
    keptForUndo: true,
    latest: true,
    dropped: true,
    staged: true,
    explicitRelease: true,
    foreign: 300,
  });
});

test("长 PCM 配音分窗取样涵盖首尾，其他长音轨不整段解码", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-shot-drop]").first().waitFor();
  const metrics = await page.evaluate(async () => {
    const { waveform } = await import("/src/lib/browserMediaWaveform.ts");
    const bytes = 16 * 1024 * 1024;
    const header = new DataView(new ArrayBuffer(44));
    const tag = (offset: number, value: string) => {
      for (let i = 0; i < value.length; i++) header.setUint8(offset + i, value.charCodeAt(i));
    };
    const int = (offset: number, value: number) => header.setUint32(offset, value, true);
    const short = (offset: number, value: number) => header.setUint16(offset, value, true);
    tag(0, "RIFF");
    int(4, bytes + 36);
    tag(8, "WAVEfmt ");
    int(16, 16);
    short(20, 1);
    short(22, 1);
    int(24, 48000);
    int(28, 96000);
    short(32, 2);
    short(34, 16);
    tag(36, "data");
    int(40, bytes);
    const quiet = new Uint8Array(bytes / 2),
      loud = new Int16Array(bytes / 4).fill(-16384);
    const blob = new Blob([header, quiet, loud], { type: "audio/wav" });
    let max = 0,
      total = 0;
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      max = Math.max(max, this.size);
      total += this.size;
      return read.call(this);
    };
    const signal = new AbortController().signal;
    const peaks = await waveform(blob, bytes / 96000, signal);
    const skipped = await waveform(blob.slice(0, blob.size, "audio/mpeg"), 3600, signal);
    return { max, total, first: peaks?.[0], last: peaks?.[peaks.length - 1], skipped: !skipped };
  });
  expect(metrics).toMatchObject({ first: 0, last: 0.5, skipped: true });
  expect(metrics.max).toBeLessThanOrEqual(65536);
  expect(metrics.total).toBeLessThanOrEqual(8 * 1024 * 1024 + 65536);
});

test("小图复用原始地址，未被工程接收的批次及时释放", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-shot-drop]").first().waitFor();
  const result = await page.evaluate(async () => {
    const { importBrowserFiles, getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 90;
    const tile = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    const files = Array.from(
      { length: 50 },
      (_, i) => new File([tile], i + ".png", { type: "image/png" }),
    );
    const assets = await importBrowserFiles(files);
    const paths = assets.map((a) => a.source_path);
    const own = paths.filter((url) => getBrowserBlob(url)).length;
    const reused = assets.every((a) => a.source_path === a.thumbnail_path);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { count: assets.length, own, reused, freed: paths.every((url) => !getBrowserBlob(url)) };
  });
  expect(result).toEqual({ count: 50, own: 50, reused: true, freed: true });
});
