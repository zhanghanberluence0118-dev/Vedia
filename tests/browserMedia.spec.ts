import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Asset } from "../src/types/vedia";
import { verifyWebmDuration } from "../src/lib/browserMediaWebm";

type Upload = { name: string; mimeType: string; buffer: Buffer };
function still(name = "镜头 A.PNG"): Upload {
  return {
    name,
    mimeType: "image/png",
    buffer: execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=red:size=480x640",
      "-frames:v",
      "1",
      "-threads",
      "1",
      "-f",
      "image2pipe",
      "-c:v",
      "png",
      "pipe:1",
    ]),
  };
}
function voice(duration = 1.2): Upload {
  return {
    name: "临时配音.wav",
    mimeType: "audio/wav",
    buffer: execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=f=470:r=16000:d=" + duration,
      "-f",
      "wav",
      "pipe:1",
    ]),
  };
}
function movie(audio: boolean): Upload {
  const name = audio ? "含原声.mp4" : "无原声.mp4";
  const path = test.info().outputPath(name);
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=320x180:d=1.2:r=25",
    ...(audio ? ["-f", "lavfi", "-i", "sine=f=700:r=16000:d=1.2", "-c:a", "aac"] : []),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-threads",
    "1",
    "-movflags",
    "+faststart",
    path,
  ]);
  return { name, mimeType: "video/mp4", buffer: readFileSync(path) };
}

async function open(page: Page, anotherShot = false) {
  await page.goto("/");
  await page.locator("[data-shot-drop]").first().waitFor();
  return page.evaluate(async (another) => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    if (another) {
      const project = blankProject();
      const shots = project.episodes[0].scenes[0].shots;
      shots.push({ ...structuredClone(shots[0]), id: "drop-destination", number: 2 });
      store.getState().loadProject(project, null);
    }
    // Exercise the actual shared API with a trusted gesture, without depending
    // on which panel happens to expose an import button at this window size.
    const { pickAndProbeMedia } = await import("/src/lib/api.ts");
    const button = document.createElement("button");
    button.id = "choose-local-media";
    button.textContent = "选择";
    button.style.cssText = "position:fixed;top:0;left:0;z-index:9999";
    button.onclick = async () => {
      const scene = store.getState();
      button.dataset.result = "loading";
      try {
        const mode = button.dataset.mode === "audio" ? "audio" : "video";
        const files = await pickAndProbeMedia(mode, button.dataset.single !== "yes");
        if (files.length)
          scene.attachAssetsToShot(
            scene.selectedShotId!,
            mode === "audio" ? "voice" : "picture",
            files,
          );
        button.dataset.result = files.length ? "added" : "cancelled";
      } catch (error) {
        button.dataset.result = String(error);
      }
    };
    document.body.append(button);
    return store.getState().project.episodes[0].scenes[0].shots.map((shot) => shot.id);
  }, anotherShot);
}

async function choose(page: Page, mode: "video" | "audio", multiple = true) {
  const button = page.locator("#choose-local-media");
  await button.evaluate(
    (el, [mode, single]) => Object.assign((el as HTMLElement).dataset, { mode, single }),
    [mode, multiple ? "no" : "yes"],
  );
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), button.click()]);
  expect(picker.isMultiple()).toBe(multiple);
  return picker;
}

const snapshot = (page: Page) =>
  page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    return {
      history: s.undoStack.length,
      redo: s.redoStack.length,
      assets: s.project.assets,
      shots: s.project.episodes[0].scenes[0].shots,
      id: s.selectedShotId,
      busy: s.busyLabel,
      toast: s.toast?.text,
    };
  });
const loaded = (page: Page, urls: string[]) =>
  page.evaluate(async (urls) => {
    const { getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    return urls.map((url) => !!getBrowserBlob(url));
  }, urls);
const urlsOf = (assets: Asset[]) =>
  assets.flatMap((a) => [a.source_path, ...(a.thumbnail_path ? [a.thumbnail_path] : [])]);

async function drag(page: Page, id: string | null, files: Upload[]) {
  const events = await page.evaluate(
    ({ id, files }) => {
      const data = new DataTransfer();
      for (const item of files)
        data.items.add(
          new File([Uint8Array.from(atob(item.content), (c) => c.charCodeAt(0))], item.name, {
            type: item.type,
          }),
        );
      const target = id
        ? document.querySelector<HTMLElement>('[data-shot-drop="' + id + '"]')!
        : document.body;
      const fire = (type: string) =>
        !target.dispatchEvent(
          new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
        );
      const over = fire("dragover");
      const highlighted = target.classList.contains("drop-target");
      const dropped = fire("drop");
      return { over, highlighted, dropped, cleared: !target.classList.contains("drop-target") };
    },
    {
      id,
      files: files.map((f) => ({
        name: f.name,
        type: f.mimeType,
        content: f.buffer.toString("base64"),
      })),
    },
  );
  return events;
}

test("本地文件选择器保留批次顺序和原字节，识别画幅、静音与原声，整批撤销和重做", async ({ page }) => {
  await open(page);
  const batch = [still(), movie(true), movie(false)];
  const picker = await choose(page, "video");
  await picker.setFiles(batch);
  await expect(page.locator("#choose-local-media")).toHaveAttribute("data-result", "added");
  const { assets, history, shots } = await snapshot(page);
  expect(history).toBe(1);
  expect(assets.map((a) => a.file_name)).toEqual(batch.map((f) => f.name));
  expect(new Set(assets.map((a) => a.id)).size).toBe(3);
  expect(assets[0]).toMatchObject({
    kind: "image",
    width: 480,
    height: 640,
    duration_us: 3_000_000,
    has_audio: false,
  });
  expect(assets[1]).toMatchObject({
    kind: "video",
    width: 320,
    height: 180,
    duration_us: 1_200_000,
    has_audio: true,
  });
  expect(assets[2]).toMatchObject({ kind: "video", has_audio: false });
  expect(shots[0].active_picture_id).toBe(shots[0].picture_takes[2].id);
  const metrics = await page.evaluate(
    async ({ assets, originals }) => {
      const { getBrowserBlob } = await import("/src/lib/browserMedia.ts");
      return Promise.all(
        assets.map(async (a, index) => {
          const poster = new Image();
          poster.src = a.thumbnail_path!;
          await poster.decode();
          const source = getBrowserBlob(a.source_path)!;
          const bytes = new Uint8Array(await source.arrayBuffer());
          const expected = atob(originals[index]);
          const unchanged =
            bytes.length === expected.length && bytes.every((b, i) => b === expected.charCodeAt(i));
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.drawImage(poster, 0, 0, 8, 8);
          const hasColor = ctx
            .getImageData(0, 0, 8, 8)
            .data.some((value, i) => i % 4 !== 3 && value > 120);
          return [unchanged, hasColor, poster.naturalWidth, poster.naturalHeight];
        }),
      );
    },
    { assets, originals: batch.map((file) => file.buffer.toString("base64")) },
  );
  expect(metrics).toEqual([
    [true, true, 270, 360],
    [true, true, 320, 180],
    [true, true, 320, 180],
  ]);
  await page.keyboard.press("Control+z");
  expect((await snapshot(page)).assets).toHaveLength(0);
  const urls = urlsOf(assets);
  expect(await loaded(page, urls)).toEqual(Array(6).fill(true));
  await page.keyboard.press("Control+Shift+z");
  expect((await snapshot(page)).assets).toEqual(assets);
  await page.keyboard.press("Control+z");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().updateProjectMeta({ name: "另一个剪辑方向" });
  });
  await expect.poll(() => loaded(page, urls)).toEqual(Array(6).fill(false));
});

test("本地视频掠览在真实画布上显示画面，切换与离开不抢焦点、不改历史", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page);
  const picker = await choose(page, "video");
  await picker.setFiles([movie(false), movie(true)]);
  const button = page.locator("#choose-local-media");
  await expect(button).toHaveAttribute("data-result", "added");
  await button.focus();
  const before = await snapshot(page);
  const cards = page.locator("[data-source-skim]");
  await expect(cards).toHaveCount(2);
  for (const card of [cards.first(), cards.last()]) {
    await card.hover();
    await expect
      .poll(() =>
        card.evaluate((el) => {
          const canvas = el.querySelector("canvas");
          if (!canvas) return false;
          const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
          return pixels.some((value, i) => i % 4 !== 3 && value > 120);
        }),
      )
      .toBe(true);
    await expect(cards.locator("canvas")).toHaveCount(1);
    await expect(button).toBeFocused();
  }
  await page.mouse.move(0, 0);
  await expect(cards.locator("canvas")).toHaveCount(0);
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
  expect(await snapshot(page)).toMatchObject({ history: before.history, shots: before.shots });
});

test("拖到另一镜头会添加同类版本，混入配音、拖到空白处、忙碌和对话框均不写入", async ({ page }) => {
  const [first, second] = await open(page, true);
  const picture = still(),
    audio = voice();
  expect(await drag(page, null, [picture])).toEqual({
    over: true,
    highlighted: false,
    dropped: true,
    cleared: true,
  });
  await drag(page, first, [audio, picture]);
  await expect.poll(async () => (await snapshot(page)).toast).toContain("分批");
  expect((await snapshot(page)).history).toBe(0);
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "block-import";
    document.body.append(dialog);
    dialog.showModal();
  });
  expect(await drag(page, first, [picture])).toMatchObject({
    highlighted: false,
    cleared: true,
    dropped: true,
  });
  await page.evaluate(async () => {
    document.getElementById("block-import")!.remove();
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setBusy("工作中");
  });
  expect(await drag(page, first, [picture])).toMatchObject({ highlighted: false, dropped: true });
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setBusy(null);
  });
  expect(await drag(page, second, [picture, still("镜头 B.png")])).toEqual({
    over: true,
    highlighted: true,
    dropped: true,
    cleared: true,
  });
  await expect.poll(async () => (await snapshot(page)).busy).toBeNull();
  const s = await snapshot(page);
  expect(s).toMatchObject({ history: 1, id: second });
  expect(s.shots[0].picture_takes).toHaveLength(0);
  expect(s.shots[1].picture_takes).toHaveLength(2);
  await drag(page, second, [audio]);
  await expect.poll(async () => (await snapshot(page)).history).toBe(2);
  const done = await snapshot(page);
  expect(done.shots[1].voice_takes).toHaveLength(1);
  expect(done.assets[2]).toMatchObject({
    kind: "audio",
    has_audio: true,
    duration_us: 1_200_000,
    width: null,
    height: null,
  });
  const wave = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    return [
      image.naturalWidth,
      image.naturalHeight,
      ctx.getImageData(32, 32, 1, 1).data[3],
      ctx.getImageData(32, 0, 1, 1).data[3],
    ];
  }, done.assets[2].thumbnail_path!);
  expect(wave).toEqual([1600, 64, 255, 0]);
  expect(
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData("text/plain", "仅文本");
      return document
        .querySelector("[data-shot-drop]")!
        .dispatchEvent(
          new DragEvent("dragover", { dataTransfer: data, cancelable: true, bubbles: true }),
        );
    }),
  ).toBe(true);
});

test("多文件失败全部回滚，取消、过短、伪装的播放列表均不留 URL、输入框或历史", async ({ page }) => {
  await open(page);
  const button = page.locator("#choose-local-media");
  const picker = await choose(page, "audio", false);
  await picker.setFiles([]);
  await expect(button).toHaveAttribute("data-result", "cancelled");
  await page.evaluate(() => {
    const urls: string[] = [];
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      urls.push(url);
      return url;
    };
    Object.assign(window, { createdUrls: urls });
  });
  const picture = await choose(page, "video");
  await picture.setFiles([
    still(),
    { name: "破损.jpg", mimeType: "image/jpeg", buffer: Buffer.from([255, 216, 255, 0]) },
  ]);
  await expect(button).toHaveAttribute("data-result", /破损.jpg/);
  const allocated = await page.evaluate(() => (window as any).createdUrls as string[]);
  expect(allocated.length).toBeGreaterThanOrEqual(3);
  expect(await loaded(page, allocated)).toEqual(Array(allocated.length).fill(false));
  const short = await choose(page, "audio");
  await short.setFiles(voice(0.05));
  await expect(button).toHaveAttribute("data-result", /0.1 秒/);
  const silent = await choose(page, "audio");
  await silent.setFiles({ name: "伪装的音频.m4a", mimeType: "audio/mp4", buffer: movie(false).buffer });
  await expect(button).toHaveAttribute("data-result", /伪装的音频.m4a/);
  const remoteRequests: string[] = [];
  await page.route("https://invalid.example/**", (route) => route.abort());
  page.on("request", (r) => {
    if (new URL(r.url()).hostname === "invalid.example") remoteRequests.push(r.url());
  });
  const hidden = await choose(page, "video");
  await hidden.setFiles({
    name: "列表.mp4",
    mimeType: "application/vnd.apple.mpegurl",
    buffer: Buffer.from("#EXTM3U\n#EXTINF:10,\nhttps://invalid.example/foo.mp4"),
  });
  await expect(button).toHaveAttribute("data-result", /内容与所选类型不符/);
  expect(remoteRequests).toEqual([]);
  expect(await snapshot(page)).toMatchObject({ assets: [], history: 0, busy: null });
  await expect(
    page.locator('input[type="file"][accept*=".mp4"],input[type="file"][accept*=".wav"]'),
  ).toHaveCount(0);
});

test("流式 WebM 有超出浏览器上报时长的帧时拒绝静默截断", async () => {
  const bytes = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=128x72:r=25:d=1.2",
    "-threads",
    "1",
    "-f",
    "webm",
    "pipe:1",
  ]);
  const file = new Blob([new Uint8Array(bytes)], { type: "video/webm" });
  await expect(verifyWebmDuration(file, 0.52)).rejects.toThrow(/视频开头的时长/);
  await verifyWebmDuration(file, 1.2);
});

test("Esc 或重载同名工程使在途拖放失效，迟到的缩略图不污染新工程", async ({ page }) => {
  const [shot] = await open(page);
  await page.evaluate(() => {
    const queue: Array<() => void> = [];
    const urls: string[] = [];
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      urls.push(url);
      return url;
    };
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      queue.push(() => original.call(this, ...args));
    };
    Object.assign(window, { pendingThumbnails: queue, createdUrls: urls });
  });
  for (const mode of ["escape", "reload"]) {
    await drag(page, shot, [mode === "escape" ? movie(true) : still()]);
    await page.waitForFunction(() => (window as any).pendingThumbnails.length === 1);
    if (mode === "escape") await page.keyboard.press("Escape");
    else
      await page.evaluate(async () => {
        const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
        store.getState().loadProject(structuredClone(store.getState().project), null);
      });
    await expect.poll(async () => (await snapshot(page)).busy).toBeNull();
    await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
    const urls = await page.evaluate(async () => {
      (window as any).pendingThumbnails.shift()();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return (window as any).createdUrls as string[];
    });
    expect(await loaded(page, urls)).toEqual(Array(urls.length).fill(false));
    expect(await snapshot(page)).toMatchObject({ history: 0, assets: [] });
  }
});

test("桌面版继续交给原生选择器和探测命令", async ({ page }) => {
  await open(page);
  const calls = await page.evaluate(async () => {
    const { pickAndProbeMedia } = await import("/src/lib/api.ts");
    const calls: unknown[] = [];
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: any) => {
          if (cmd === "plugin:dialog|open") {
            calls.push([cmd, args.options.multiple]);
            return "/本地/对白.wav";
          }
          if (cmd === "probe_local_files") {
            calls.push([cmd, args.paths]);
            return [];
          }
        },
      },
    });
    await pickAndProbeMedia("audio", false);
    return calls;
  });
  expect(calls).toEqual([
    ["plugin:dialog|open", false],
    ["probe_local_files", ["/本地/对白.wav"]],
  ]);
});
