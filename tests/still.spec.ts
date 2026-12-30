import { expect, test, type Page } from "@playwright/test";
import { codeAt, marker, readStill } from "./stillFixtures";
import { macDesktop } from "./nativeDesktop";

async function load(page: Page, video?: string) {
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await page.evaluate(async (raw) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const { registerBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const state = store.getState();
    const p = structuredClone(state.project);
    p.name = "影片/原画";
    const ep = p.episodes[0];
    ep.bgm_clips = [];
    ep.cuts = [];
    ep.scenes = ep.scenes.slice(0, 1);
    ep.scenes[0].shots = ep.scenes[0].shots.slice(0, 2);
    const shot = ep.scenes[0].shots[1];
    shot.dialogue_text = "不应出现在画面中的字幕";
    shot.subtitle_enabled = true;
    const take = shot.picture_takes[0];
    take.trim_in_us = 480000;
    take.trim_out_us = 1120000;
    const asset = p.assets.find((a) => a.id === take.asset_id);
    let file: File;
    if (raw) {
      file = new File([Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))], "原片.mp4", {
        type: "video/mp4",
      });
      Object.assign(p.settings, { aspect: "1:1", width: 320, height: 320 });
      Object.assign(asset, { kind: "video", width: 160, height: 90 });
    } else {
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 160;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "rgba(255,0,0,0.5)";
      ctx.fillRect(0, 0, 40, 160);
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(40, 0, 40, 160);
      const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!)));
      file = new File([blob], "原画.png", { type: "image/png" });
      Object.assign(p.settings, { aspect: "16:9", width: 321, height: 181 });
      Object.assign(asset, { kind: "image", width: 80, height: 160 });
    }
    Object.assign(asset, {
      source_path: registerBrowserBlob(file),
      thumbnail_path: null,
      file_name: file.name,
      has_audio: false,
      duration_us: 2000000,
    });
    state.loadProject(p, null);
    state.setPlayheadUs(3640000);
  }, video);
  await expect(page.getByLabel("工程名称")).toHaveValue("影片/原画");
}

const view = (page: Page) => page.getByRole("button", { name: "监视器视图" });
const item = (page: Page) => page.getByRole("menuitem", { name: /导出当前帧/ });

async function setTime(page: Page, us: number) {
  await page.evaluate(async (us) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setPlayheadUs(us);
  }, us);
}

async function command(page: Page) {
  await page.keyboard.press("Control+k");
  const panel = page.getByRole("dialog", { name: "命令搜索" });
  const field = panel.getByRole("combobox");
  await field.fill("导出当前帧");
  await expect(panel.getByRole("option", { name: /导出当前帧/ })).toBeVisible();
  return field;
}

async function download(page: Page, palette = false) {
  const pending = page.waitForEvent("download");
  if (palette) await (await command(page)).press("Enter");
  else {
    await view(page).click();
    await item(page).click();
  }
  return pending;
}

test("监视器和命令搜索按播放头导出原片。放大、字幕和辅助线不会进 PNG", async ({ page }, info) => {
  await load(page, marker(info.outputPath("marker.mp4")));
  await page.getByTitle("安全框", { exact: true }).click();
  for (const name of ["显示三分线", "放大至 2 倍"]) {
    await view(page).click();
    await page.getByRole("menuitem", { name }).click();
  }
  await expect(page.locator(".viewer-canvas")).toHaveAttribute("data-scale", "2");
  for (const [time, index, source] of [
    [3640000, 91, 15],
    [3520000, 88, 12],
    [4160000, 103, 27],
  ]) {
    await setTime(page, time);
    const output = await download(page, index === 103);
    expect(output.suggestedFilename()).toBe(
      "影片_原画-01-02-" + String(index).padStart(6, "0") + "f.png",
    );
    const pixel = await readStill(output, 320, 320);
    for (const y of [0, 50, 268, 319]) expect(pixel(160, y)).toEqual([0, 0, 0]);
    for (const y of [80, 160, 232]) {
      expect(codeAt((j) => pixel(j * 32 + 16, y)[0])).toBe(source);
      const grey = pixel(280, y);
      expect(grey.every((v) => Math.abs(v - 180) < 5)).toBe(true);
    }
  }
  expect(
    await page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState();
      return [s.selectedShotId, s.playheadUs, s.isPlaying, s.undoStack.length, s.busyLabel];
    }),
  ).toEqual(["s0", 4160000, false, 0, null]);
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
});

test("透明静图按工程奇数画幅铺黑底，播放中取帧会暂停", async ({ page }) => {
  await load(page);
  await view(page).click();
  const pending = page.waitForEvent("download");
  await item(page).evaluate(async (button) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setIsPlaying(true);
    (button as HTMLButtonElement).click();
  });
  const pixel = await readStill(await pending, 321, 181);
  expect(pixel(80, 90)).toEqual([0, 0, 0]);
  expect(pixel(238, 90)).toEqual([0, 0, 0]);
  expect(pixel(130, 90)[0]).toBeCloseTo(128, -1);
  expect(pixel(130, 90).slice(1)).toEqual([0, 0]);
  expect(pixel(190, 90)).toEqual([0, 255, 0]);
  expect(
    await page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      return store.getState().isPlaying;
    }),
  ).toBe(false);
});

test("无画面或原片离线时禁用入口，命令搜索显示原因", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名工程");
  await view(page).click();
  await expect(item(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  const input = await command(page);
  const result = page.getByRole("option", { name: /导出当前帧/ });
  await expect(result).toHaveAttribute("aria-disabled", "true");
  await expect(result).toContainText("播放头处没有画面");
  await input.press("Escape");
  await load(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState(),
      p = structuredClone(s.project);
    p.assets.find((a) => a.id === "4").source_path = "offline://4";
    s.loadProject(p, null);
    s.setPlayheadUs(3640000);
  });
  await view(page).click();
  await expect(item(page)).toBeDisabled();
  await page.keyboard.press("Escape");
  await command(page);
  await expect(result).toContainText("缺少原片");
});

test("取消或重开同编号工程会作废迟到的 PNG，不启动下载", async ({ page }) => {
  await load(page);
  let count = 0;
  page.on("download", () => count++);
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, ...rest) {
      if (this.width === 321 && this.height === 181) (window as any).finishPNG = done;
      else encode.call(this, done, ...rest);
    };
  });
  for (const abort of ["key", "reload"]) {
    await view(page).click();
    await item(page).click();
    await page.waitForFunction(() => !!(window as any).finishPNG);
    await expect(page.getByText(/正在导出 PNG/)).toBeVisible();
    if (abort === "key") await page.keyboard.press("Escape");
    else
      await page.evaluate(async () => {
        const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
        const s = store.getState();
        s.loadProject(s.project, null);
      });
    await expect(page.getByText(/正在导出 PNG/)).toHaveCount(0);
    await page.evaluate(async () => {
      (window as any).finishPNG(new Blob(["late"], { type: "image/png" }));
      delete (window as any).finishPNG;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
  expect(count).toBe(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("桌面版只传原片工程、播放头和建议名，代理、取消及保存错误不污染工程", async ({ page }) => {
  await macDesktop(page);
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名工程");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const p = await (await fetch("/samples/last-train/project.vedia.json")).json();
    const ep = p.episodes[0];
    ep.bgm_clips = [];
    ep.cuts = [];
    ep.scenes = ep.scenes.slice(0, 1);
    ep.scenes[0].shots = ep.scenes[0].shots.slice(0, 1);
    ep.scenes[0].shots[0].picture_takes = ep.scenes[0].shots[0].picture_takes.slice(0, 1);
    p.assets = p.assets.slice(0, 1);
    p.assets[0].thumbnail_path = null;
    const calls: any[] = [];
    const w = window as any;
    w.pngCalls = calls;
    const bridge = w.__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    bridge.convertFileSrc = (path: string) =>
      "/samples/last-train/media/" + (path === "/缓存/轻量.mp4" ? "2" : "1") + ".mp4";
    bridge.invoke = async (name: string, args: any) => {
      if (name === "prepare_preview_proxy_cmd")
        return { source_path: args.path, preview_path: "/缓存/轻量.mp4" };
      if (name === "export_still") {
        calls.push(args);
        if (calls.length === 1) return null;
        if (calls.length === 2) throw { message: "同名文件已存在" };
        return "/图片/定格.png";
      }
      return invoke(name, args);
    };
    p.assets[0].source_path = "/素材/完整原片.mov";
    s.loadProject(p, null);
    s.setPlayheadUs(120000);
  });
  await view(page).click();
  await page.getByRole("menuitem", { name: "生成轻量预览" }).click();
  await expect(page.getByRole("button", { name: "切回原片" })).toBeVisible();
  for (let i = 1; i <= 3; i++) {
    await view(page).click();
    await item(page).click();
    await expect.poll(() => page.evaluate(() => (window as any).pngCalls.length)).toBe(i);
    if (i === 1) await expect(page.getByText(/已保存当前帧/)).toHaveCount(0);
    if (i === 2) await expect(page.getByRole("alert")).toContainText("同名文件已存在");
    if (i === 3) await expect(page.getByText(/已保存当前帧/)).toContainText("/图片/定格.png");
  }
  expect(
    await page.evaluate(() => {
      const args = (window as any).pngCalls[0];
      return [
        Object.keys(args).sort(),
        args.project.assets[0].source_path,
        args.playheadUs,
        args.fileName,
      ];
    }),
  ).toEqual([
    ["fileName", "playheadUs", "project"],
    "/素材/完整原片.mov",
    120000,
    "末班车-01-01-000003f.png",
  ]);
  // The clipboard path borrows a single native frame, not the proxy, and
  // does not touch the native save dialog.
  await interceptStillCopy(page);
  await page.evaluate(() => {
    const host = window as any;
    const bridge = host.__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    bridge.invoke = async (name: string, args: any) => {
      if (name !== "render_storyboard") return invoke(name, args);
      const { columns, positionsUs, cellWidth, cellHeight, project } = args;
      host.nativeCopy = [
        columns,
        positionsUs,
        cellWidth === project.settings.width,
        cellHeight === project.settings.height,
        project.assets[0].source_path,
      ];
      const canvas = document.createElement("canvas");
      canvas.width = cellWidth;
      canvas.height = cellHeight;
      const png = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!)));
      return png.arrayBuffer();
    };
  });
  await view(page).click();
  await copyItem(page).click();
  await expect(page.getByText(/已复制当前帧/)).toBeVisible();
  expect(
    await page.evaluate(() => {
      const host = window as any;
      return [host.nativeCopy, host.pngCalls.length, host.copied.length];
    }),
  ).toEqual([[1, [120000], true, true, "/素材/完整原片.mov"], 3, 1]);
});

const copyItem = (page: Page) => page.getByRole("menuitem", { name: "复制当前帧", exact: true });

async function interceptStillCopy(page: Page) {
  await page.evaluate(() => {
    const state = window as any;
    state.copied = [];
    state.copyRequests = 0;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async write(items: ClipboardItem[]) {
          state.copyRequests++;
          if (state.rejectPicture) throw new DOMException("denied", "NotAllowedError");
          const png = await items[0].getType("image/png");
          state.copied.push(png);
        },
      },
    });
  });
}

test("复制当前帧可从监视器和拼音搜索直接得到原片，拒绝写入不下载也不改工程", async ({ page }) => {
  await load(page);
  await interceptStillCopy(page);
  let downloads = 0;
  page.on("download", () => downloads++);
  await view(page).click();
  await copyItem(page).click();
  await expect(page.getByText(/已复制当前帧/)).toContainText("321 × 181");
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "命令搜索" });
  await palette.getByRole("combobox").fill("fzdqz");
  await expect(palette.getByRole("option", { name: /复制当前帧/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await palette.getByRole("combobox").press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).copied.length)).toBe(2);
  const result = await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const pictures = [];
    for (const file of (window as any).copied) {
      const photo = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = photo.width;
      canvas.height = photo.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(photo, 0, 0);
      pictures.push([file.type, photo.width, photo.height, ...ctx.getImageData(190, 90, 1, 1).data]);
      photo.close();
    }
    (window as any).rejectPicture = true;
    return { pictures, undo: store.getState().undoStack.length, playing: store.getState().isPlaying };
  });
  const expected = ["image/png", 321, 181, 0, 255, 0, 255];
  expect(result).toEqual({ pictures: [expected, expected], undo: 0, playing: false });
  await view(page).click();
  await copyItem(page).click();
  await expect(page.getByRole("alert")).toContainText("无法复制图片");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await view(page).click();
  await expect(copyItem(page)).toHaveCount(0);
  await expect(item(page)).toBeEnabled();
  expect(downloads).toBe(0);
});

test("复制中取消或重新打开同一工程，迟到的图片不能覆盖剪贴板", async ({ page }) => {
  await load(page);
  await interceptStillCopy(page);
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, ...rest) {
      if (this.width === 321 && this.height === 181) (window as any).deliverPicture = done;
      else encode.call(this, done, ...rest);
    };
  });
  for (const reload of [false, true]) {
    await view(page).click();
    await copyItem(page).click();
    await page.waitForFunction(() => !!(window as any).deliverPicture);
    await expect(page.getByText(/正在复制当前帧/)).toBeVisible();
    if (reload) {
      await page.evaluate(async () => {
        const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
        const s = store.getState();
        s.loadProject(s.project, null);
      });
    } else await page.keyboard.press("Escape");
    await expect(page.getByText(/正在复制当前帧/)).toHaveCount(0);
    await page.evaluate(async () => {
      (window as any).deliverPicture(new Blob(["late"], { type: "image/png" }));
      delete (window as any).deliverPicture;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
  expect(
    await page.evaluate(() => [(window as any).copyRequests, (window as any).copied.length]),
  ).toEqual([2, 0]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
