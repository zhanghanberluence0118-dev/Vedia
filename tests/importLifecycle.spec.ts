import { expect, test, type Page } from "@playwright/test";
import { copyFile, utimes, writeFile } from "node:fs/promises";

test.use({ viewport: { width: 1360, height: 820 } });
const media = (file: string) => "public/samples/last-train/media/" + file;

async function setup(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "导入画面", exact: true }).waitFor();
  return page.evaluate(async () => {
    const { blankProject, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const project = blankProject(),
      shots = project.episodes[0].scenes[0].shots;
    shots.push({ ...structuredClone(shots[0]), id: "other", number: 2 });
    useWorkbenchStore.getState().loadProject(project, null);
    return shots[0].id as string;
  });
}

function snapshot(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    return {
      files: s.project.assets.map((a: { file_name: string }) => a.file_name),
      pictures: s.project.episodes[0].scenes[0].shots.map(
        (shot: { picture_takes: unknown[] }) => shot.picture_takes.length,
      ),
      voices: s.project.episodes[0].scenes[0].shots.map(
        (shot: { voice_takes: unknown[] }) => shot.voice_takes.length,
      ),
      music: s.project.episodes[0].bgm_clips.map((clip: { label: string }) => clip.label),
      selected: s.selectedShotId,
      head: s.playheadUs,
      undo: s.undoStack.length,
      busy: !!s.busyLabel,
      percent: s.busyAction?.percent,
    };
  });
}

const monitor = (page: Page) => page.getByRole("button", { name: "导入画面", exact: true });
const cancel = (page: Page) => page.getByTitle("取消 (Esc)");

test("从监视器和版本池选择画面、配音，保留文件顺序和当前播放头", async ({ page }) => {
  const selected = await setup(page);
  const [choose] = await Promise.all([page.waitForEvent("filechooser"), monitor(page).click()]);
  expect(choose.isMultiple()).toBe(true);
  await choose.setFiles([media("1.mp4"), media("2.jpg")]);
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ files: ["1.mp4", "2.jpg"], pictures: [2, 0], selected, undo: 1, busy: false });
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().setPlayheadUs(750000);
  });
  await page.getByRole("button", { name: "筛选版本" }).click();
  await page.getByLabel("查找版本").fill("不匹配");
  const [add] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByTitle("导入视频或图片").click(),
  ]);
  await add.setFiles(media("3.jpg"));
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ pictures: [3, 0], selected, head: 750000, undo: 2, busy: false });
  await expect(page.getByLabel("查找版本")).toHaveCount(0);
  await page.getByRole("button", { name: "配音 (0)" }).click();
  const [sound] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "导入配音版本" }).click(),
  ]);
  await sound.setFiles(media("tick.wav"));
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ voices: [1, 0], head: 750000, undo: 3, busy: false });
  await page.keyboard.press("Control+z");
  await expect.poll(() => snapshot(page)).toMatchObject({ voices: [0, 0], head: 750000, undo: 2 });
});

async function holdPosters(page: Page) {
  await page.evaluate(() => {
    const callbacks: Array<() => void> = [],
      urls: string[] = [],
      canvases: HTMLCanvasElement[] = [];
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      canvases.push(this);
      callbacks.push(() => original.call(this, ...args));
    };
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      urls.push(url);
      return url;
    };
    Object.assign(window, { callbacks, urls, canvases });
  });
  const waitFor = (n: number) => page.waitForFunction((n) => (window as any).callbacks.length === n, n);
  const resume = () => page.evaluate(() => (window as any).callbacks.shift()());
  const released = () =>
    page.evaluate(async () => {
      const { getBrowserBlob } = await import("/src/lib/browserMedia.ts");
      const urls = (window as any).urls as string[];
      const canvases = (window as any).canvases as HTMLCanvasElement[];
      return {
        allocated: urls.length,
        free: urls.every((url) => !getBrowserBlob(url)),
        cleared: canvases.every((c) => !c.width && !c.height),
      };
    });
  return { waitFor, resume, released };
}

test("取消一次批量导入后立刻重选，迟到的封面不得释放新任务或留下旧文件", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await setup(page);
  const { waitFor, resume, released } = await holdPosters(page);
  const [first] = await Promise.all([page.waitForEvent("filechooser"), monitor(page).click()]);
  await first.setFiles([media("1.mp4"), media("2.mp4")]);
  await waitFor(1);
  await resume();
  await waitFor(1);
  expect(await snapshot(page)).toMatchObject({ busy: true, percent: 50, undo: 0, files: [] });
  await cancel(page).click();
  expect((await released()).allocated).toBeGreaterThanOrEqual(3);
  expect(await released()).toMatchObject({ free: true, cleared: true });
  await expect(page.locator("[data-frame-decoder]")).toHaveCount(0);
  const [next] = await Promise.all([page.waitForEvent("filechooser"), monitor(page).click()]);
  await next.setFiles(media("3.mp4"));
  await waitFor(2);
  await resume();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  expect(await snapshot(page)).toMatchObject({ busy: true, undo: 0, files: [] });
  await resume();
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ busy: false, files: ["3.mp4"], pictures: [1, 0], undo: 1 });
  expect(errors).toEqual([]);
});

async function desktop(page: Page) {
  await page.addInitScript(() => {
    const jobs: Array<{ paths: string[]; finish: (fail?: boolean) => void }> = [];
    let ticket = 0;
    const host = window as any;
    host.jobs = jobs;
    host.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    host.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => ++ticket,
      unregisterCallback() {},
      convertFileSrc: () => "",
      invoke: async (cmd: string, args: any) => {
        if (cmd === "plugin:event|listen") return args.handler;
        if (cmd === "plugin:dialog|open")
          return [args.options.title.includes("音频") ? "选定.wav" : "选定.mov"];
        if (cmd === "probe_local_files") {
          const paths: string[] = args.paths;
          return new Promise((resolve, reject) =>
            jobs.push({
              paths,
              finish(fail = false) {
                if (fail) reject(new Error("已作废的探测失败"));
                else
                  resolve(
                    paths.map((path) => {
                      const voice = path.endsWith(".wav");
                      return {
                        id: path,
                        kind: voice ? "audio" : "video",
                        source_path: path,
                        file_name: path,
                        thumbnail_path: null,
                        width: voice ? null : 320,
                        height: voice ? null : 180,
                        duration_us: 3000000,
                        has_audio: voice,
                      };
                    }),
                  );
              },
            }),
          );
        }
      },
    };
  });
}

function drop(page: Page, files: string[], shot = "other") {
  return page.evaluate(
    async ({ files, shot }) => {
      const { dropOnShot } = await import("/src/lib/drop.ts");
      void dropOnShot(shot, files);
      return (window as any).jobs.length;
    },
    { files, shot },
  );
}

function finish(page: Page, index: number, fail = false) {
  return page.evaluate(
    async ({ index, fail }) => {
      (window as any).jobs[index].finish(fail);
      await new Promise(requestAnimationFrame);
    },
    { index, fail },
  );
}

test("原生模拟，工程编号和镜头编号都相同，重新打开后旧选择器和拖入都不得回写", async ({ page }) => {
  await desktop(page);
  const first = await setup(page);
  await monitor(page).click();
  await page.waitForFunction(() => (window as any).jobs.length === 1);
  for (const [index, clone] of [true, false].entries()) {
    if (index) expect(await drop(page, ["迟到.mov"])).toBe(2);
    await page.evaluate(async (clone) => {
      const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      const state = useWorkbenchStore.getState();
      state.loadProject(clone ? structuredClone(state.project) : state.project, null);
    }, clone);
    await expect.poll(() => snapshot(page)).toMatchObject({ busy: false, selected: first });
    await finish(page, index);
    expect(await snapshot(page)).toMatchObject({
      files: [],
      pictures: [0, 0],
      selected: first,
      undo: 0,
    });
  }
});

test("原生模拟，同名进度条的下一次拖入不受已取消的原生回调影响", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await desktop(page);
  const first = await setup(page);
  expect(await drop(page, ["旧.mov", "旧二.mov"])).toBe(1);
  await page.keyboard.press("Escape");
  await expect.poll(() => snapshot(page)).toMatchObject({ busy: false, undo: 0 });
  expect(await drop(page, ["新一.wav", "新二.wav"])).toBe(2);
  await finish(page, 0, true);
  await expect(cancel(page)).toBeVisible();
  expect(await snapshot(page)).toMatchObject({ busy: true, selected: first, files: [], undo: 0 });
  await expect(page.getByText("已作废的探测失败")).toHaveCount(0);
  await finish(page, 1);
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({
      files: ["新一.wav", "新二.wav"],
      voices: [0, 2],
      selected: "other",
      undo: 1,
      busy: false,
    });
  await page.keyboard.press("Control+z");
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ files: [], voices: [0, 0], selected: first, undo: 0 });
  expect(errors).toEqual([]);
});

test("原生模拟，切到另一镜再切回来也会作废已打开的选择器", async ({ page }) => {
  await desktop(page);
  const first = await setup(page);
  await page.getByRole("button", { name: "导入视频或图片" }).click();
  await page.waitForFunction(() => (window as any).jobs.length === 1);
  await page.evaluate(async (id) => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    state.selectShot("other");
    state.selectShot(id);
  }, first);
  await finish(page, 0);
  expect(await snapshot(page)).toMatchObject({ busy: false, selected: first, files: [], undo: 0 });
});

test("最后一张封面生成前首个原件被替换，整批回滚并点明失效文件", async ({ page }, info) => {
  await setup(page);
  const { waitFor, resume, released } = await holdPosters(page);
  const changed = info.outputPath("原件发生变化.jpg");
  await copyFile(media("1.jpg"), changed);
  // Safari can compare modification times at whole-second precision.
  await utimes(changed, 1_600_000_000, 1_600_000_000);
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), monitor(page).click()]);
  await picker.setFiles([changed, media("2.mp4")]);
  await waitFor(1);
  await resume();
  await waitFor(1);
  await writeFile(changed, "文件已替换");
  await resume();
  await expect(page.getByRole("alert")).toContainText("「原件发生变化.jpg」已无法读取");
  expect(await snapshot(page)).toMatchObject({ busy: false, undo: 0, files: [] });
  expect(await released()).toMatchObject({ free: true, cleared: true });
});

test("时间线整批选入配乐会选中末条，单次撤销不遗留音频，配音仍附到本镜", async ({ page }) => {
  const selected = await setup(page);
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "添加配乐", exact: true }).click(),
  ]);
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles([media("tick.wav"), media("rail.wav")]);
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ voices: [0, 0], selected, music: ["tick.wav", "rail.wav"], busy: false, undo: 1 });
  await page.getByRole("button", { name: "选择并调节配乐" }).click();
  await expect(page.getByRole("group", { name: "调节配乐 rail.wav" })).toBeVisible();
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().undo();
  });
  await expect.poll(() => snapshot(page)).toMatchObject({ music: [], files: [], selected, undo: 0 });
  const [voice] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByTitle("为所选镜头添加配音").click(),
  ]);
  await voice.setFiles(media("tick.wav"));
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ selected, music: [], voices: [1, 0], undo: 1, busy: false });
});

test("原生配乐允许切换所选镜头，却不能跨越重新打开的同一工程", async ({ page }) => {
  await desktop(page);
  await setup(page);
  const music = page.getByRole("button", { name: "添加配乐", exact: true });
  await music.click();
  await page.waitForFunction(() => (window as any).jobs.length === 1);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    state.loadProject(state.project, null);
  });
  await finish(page, 0);
  expect(await snapshot(page)).toMatchObject({ busy: false, undo: 0, music: [] });
  await music.click();
  await page.waitForFunction(() => (window as any).jobs.length === 2);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().selectShot("other");
  });
  expect((await snapshot(page)).busy).toBe(true);
  await finish(page, 1);
  await expect
    .poll(() => snapshot(page))
    .toMatchObject({ busy: false, undo: 1, music: ["选定.wav"], selected: "other" });
});

test("选择器提前获取焦点仍可慢选文件，宿主漏发取消时返回编辑会清理", async ({ page }) => {
  await page.clock.install();
  await setup(page);
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), monitor(page).click()]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(1500);
  expect((await snapshot(page)).busy).toBe(true);
  await picker.setFiles(media("2.jpg"));
  await expect.poll(() => snapshot(page)).toMatchObject({ files: ["2.jpg"], busy: false, undo: 1 });
  await Promise.all([page.waitForEvent("filechooser"), page.getByTitle("导入视频或图片").click()]);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointerdown")));
  await expect.poll(() => snapshot(page)).toMatchObject({ files: ["2.jpg"], busy: false, undo: 1 });
  await expect(page.locator('input[type="file"][accept*=".mp4"]')).toHaveCount(0);
});

test("旧版选择器不支持 cancel 事件，焦点回到页面后也能退出并再次导入", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    let proto: object | null = HTMLInputElement.prototype;
    while (proto) {
      if (Object.prototype.hasOwnProperty.call(proto, "oncancel"))
        Reflect.deleteProperty(proto, "oncancel");
      proto = Object.getPrototypeOf(proto);
    }
  });
  await setup(page);
  await Promise.all([page.waitForEvent("filechooser"), monitor(page).click()]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.clock.fastForward(1500);
  await expect.poll(() => snapshot(page)).toMatchObject({ busy: false, undo: 0 });
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), monitor(page).click()]);
  await picker.setFiles(media("3.jpg"));
  await expect.poll(() => snapshot(page)).toMatchObject({ files: ["3.jpg"], busy: false, undo: 1 });
});
