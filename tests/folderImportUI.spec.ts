import { expect, test, type Locator, type Page } from "@playwright/test";

const title = "按镜头目录导入";
const panel = (page: Page) => page.getByRole("dialog", { name: title });
const button = (parent: Page | Locator, name: string) =>
  parent.getByRole("button", { name, exact: true });
const directory = (view: Locator, name: string) => view.getByLabel("导入目录 " + name, { exact: true });
const list = (view: Locator) => view.getByRole("list", { name: "镜头目录" });
const entry = (view: Locator, name: string) => list(view).getByTitle(name, { exact: true });
const preview = (view: Locator) => view.getByRole("listbox", { name: "导入预检" });

// Keep the desktop IPC boundary while exercising real local image/audio bytes,
// an unmodified workbench, and both halves of the confirmation transaction.
async function open(page: Page) {
  await button(page, "工程管理").click();
  await button(page, title).click();
  const view = panel(page);
  await button(view, "选择父目录").click();
  return view;
}

type Fixture = "editor" | "batch" | "many" | "empty";
async function setup(page: Page, fixture: Fixture = "editor") {
  await page.addInitScript((fixture) => {
    const w = window as any;
    const root = "/样片/第一集";
    let id = 0;
    const names =
      fixture === "many" ? Array.from({ length: 1000 }, (_, i) => "S1-" + (i + 1)) : ["S01-01"];
    const plan: Record<string, string[]> =
      fixture === "editor"
        ? {
            "S01-01": ["拍摄/全景.jpg", "全景.jpg", "旁白.wav", "剔除.jpg"],
            候车: ["冲突.jpg"],
            回望: ["定格.jpg"],
            落单: ["散图.jpg"],
          }
        : fixture === "empty"
          ? {}
          : Object.fromEntries(
              names.map((name, i) => [
                name,
                Array.from(
                  {
                    length: fixture === "batch" ? 10 : i === 24 ? 36 : 1,
                  },
                  (_, j) => "图" + (j + 1) + ".jpg",
                ),
              ]),
            );
    const groups = Object.fromEntries(
      Object.entries(plan).map(([dir, files]) => [dir, files.map((f) => root + "/" + dir + "/" + f)]),
    );
    const state = (w.folderMock = {
      paused: "",
      fault: "",
      resume: null as null | (() => void),
      sizes: [] as number[],
      checks: [] as number[],
      audio: "",
    });
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => ++id,
      unregisterCallback() {},
      convertFileSrc: (path: string) =>
        path.endsWith(".wav") ? state.audio : "/samples/last-train/media/1.jpg",
      async invoke(cmd: string, data: any) {
        if (cmd === "plugin:event|listen") return data.handler;
        if (cmd === "plugin:dialog|open") return root;
        if (cmd === "probe_local_files") {
          state.sizes.push(data.paths.length);
          if (data.metadataOnly) state.checks.push(data.paths.length);
        }
        if (state.paused === cmd) {
          state.paused = "";
          await new Promise<void>((resolve) => {
            state.resume = resolve;
          });
          state.resume = null;
        }
        if (cmd === "list_shot_folders") return { groups, loose: 1 };
        if (cmd === "missing_assets")
          return state.fault === "missing" ? [data.project.assets[0].id] : [];
        if (cmd === "probe_local_files") {
          if (state.fault === "failure") throw Error("探测失败");
          return data.paths.map((path: string, i: number) => {
            const voice = path.endsWith(".wav");
            return {
              id: "file" + ++id,
              kind: voice ? "audio" : "image",
              source_path: path,
              file_name: state.fault === "rename" && !i ? "其他.jpg" : path.split("/").pop(),
              duration_us: state.fault === "changed" ? 5_000_000 : 4_000_000,
              has_audio: voice,
              width: voice ? null : 1280,
              height: voice ? null : 720,
              thumbnail_path: voice || data.metadataOnly ? null : path,
            };
          });
        }
        return [];
      },
    };
  }, fixture);
  await page.goto("/");
  await page.getByRole("textbox", { name: "工程名称" }).waitFor();
  await page.evaluate(async (kind) => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const project = blankProject(),
      scene = project.episodes[0].scenes[0];
    const titles =
      kind === "many"
        ? Array.from({ length: 1000 }, (_, i) => "月台 " + (i + 1))
        : ["候车", "回望", "回望"];
    scene.shots = titles.map((title, i) => ({
      ...structuredClone(scene.shots[0]),
      title,
      number: i + 1,
      dialogue_text: "对白 " + (i + 1),
      id: "s" + (i + 1),
    }));
    store.getState().loadProject(project, null);
    if (kind === "editor") {
      const blob = await fetch("/samples/last-train/media/rail.wav").then((r) => r.blob());
      (window as any).folderMock.audio = URL.createObjectURL(blob);
    }
  }, fixture);
  return open(page);
}

async function state(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    return {
      history: s.undoStack.length,
      assets: s.project.assets.length,
      shots: s.project.episodes[0].scenes[0].shots
        .slice(0, 3)
        .map((shot) => [shot.picture_takes.length, shot.voice_takes.length]),
      first: s.project.episodes[0].scenes[0].shots[0].active_picture_id,
      sizes: (window as any).folderMock.sizes as number[],
      checks: (window as any).folderMock.checks as number[],
    };
  });
}

async function mock(page: Page, options: { fault?: string; paused?: string }) {
  await page.evaluate((patch) => Object.assign((window as any).folderMock, patch), options);
}
async function resume(page: Page) {
  await page.evaluate(() => {
    (window as any).folderMock.resume();
  });
  await page.waitForFunction(() => !(window as any).folderMock.resume);
}
async function expectFit(view: Locator) {
  expect(await view.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
}

test("目录与镜头重名先确认，解决冲突后预检原图和声音，返回时保留筛选，再次扫描仅补新版本", async ({
  page,
}) => {
  const view = await setup(page);
  await expect(view).toContainText("忽略 1 个散放文件");
  await view.getByLabel("勾选筛选结果中的已匹配项").check();
  await expect(directory(view, "回望")).not.toBeChecked();
  await expect(button(view, "预检导入")).toBeDisabled();
  const filter = view.getByLabel("筛选目录");
  await filter.selectOption("clash");
  await expect(list(view).getByRole("listitem")).toHaveCount(2);
  await entry(view, "S01-01").click();
  await button(view, "仅保留此目录").click();
  await button(view, "显示全部目录").click();
  await expect(directory(view, "候车")).not.toBeChecked();
  await directory(view, "回望").check();
  await expect(button(view, "预检导入")).toBeDisabled();
  await button(view, "目标镜头 回望").click();
  const target = view.getByLabel("搜索镜头、台词或 #镜号");
  await expect(target).toBeFocused();
  await target.fill("回望 ＃３");
  const choices = view.getByRole("listbox", { name: "目标镜头列表" }).getByRole("option");
  await expect(choices).toHaveCount(1);
  await expect(choices).toContainText("对白 3");
  await target.press("Enter");
  await choices.press("Enter");
  await expect(button(view, "目标镜头 回望")).toBeFocused();
  await page.keyboard.press("Control+f");
  const search = view.getByLabel("搜索目录、镜头或文件");
  await expect(search).toBeFocused();
  await search.fill("Ｓ０１－０１ 拍摄");
  await expect(list(view).getByRole("listitem")).toHaveCount(1);
  await button(view, "取消本组").click();
  await expect(view).toContainText("已选 1 个目录");
  await directory(view, "S01-01").check();
  await view.getByLabel("导入文件 剔除.jpg").uncheck();
  await button(view, "预检导入").click();
  await expect(preview(view).getByRole("option")).toHaveCount(4);
  const still = preview(view).getByRole("option", { name: /拍摄\/全景/ });
  await still.click();
  await still.press("Space");
  const original = page.getByRole("dialog", { name: "原图预览" });
  await expect
    .poll(() => original.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(300);
  await page.keyboard.press("Escape");
  await expect(original).toHaveCount(0);
  await view.getByLabel("筛选预检结果").selectOption("voice");
  await expect(preview(view).getByRole("option")).toHaveCount(1);
  await button(view, "试听音频").click();
  const audio = view.locator("audio");
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThan(0.01);
  const held = await audio.elementHandle();
  await button(view, "调整映射").click();
  await expect(search).toHaveValue("Ｓ０１－０１ 拍摄");
  await expect(view.getByLabel("导入文件 剔除.jpg")).not.toBeChecked();
  expect(await held!.evaluate((a: HTMLAudioElement) => [a.paused, a.hasAttribute("src")])).toEqual([
    true,
    false,
  ]);
  await button(view, "预检导入").click();
  await button(view, "确认导入 4 个版本").click();
  await expect(view).toHaveCount(0);
  const result = await state(page);
  expect(result).toMatchObject({
    history: 1,
    assets: 4,
    checks: [4],
    shots: [
      [2, 1],
      [0, 0],
      [1, 0],
    ],
  });
  await open(page);
  await directory(view, "S01-01").check();
  await expect(view.getByLabel("导入文件 拍摄/全景.jpg")).toBeDisabled();
  await expect(view).toContainText("跳过 3 个重复文件");
  await button(view, "预检导入").click();
  await expect(preview(view)).toContainText("剔除.jpg");
  await expect(preview(view)).toContainText("画面 v3");
  await button(view, "确认导入 1 个版本").click();
  await expect(view).toHaveCount(0);
  expect(await state(page)).toMatchObject({ history: 2, assets: 5, first: result.first });
  await page.keyboard.press("Control+z");
  await expect.poll(() => state(page)).toMatchObject({ assets: 4, history: 1 });
  await page.keyboard.press("Control+z");
  await expect.poll(() => state(page)).toMatchObject({ assets: 0, history: 0 });
});

test("首批探测与确认均能取消，重开同 ID 工程后迟到结果不得写入", async ({ page }) => {
  const view = await setup(page, "batch");
  await directory(view, "S01-01").check();
  await mock(page, { paused: "probe_local_files" });
  await button(view, "预检导入").click();
  await expect(view).toContainText("1–8 / 10");
  await button(view, "取消操作").click();
  await resume(page);
  await expect(preview(view)).toHaveCount(0);
  expect(await state(page)).toMatchObject({ assets: 0, sizes: [8] });
  await button(view, "预检导入").click();
  await expect(preview(view).getByRole("option")).toHaveCount(10);
  await mock(page, { paused: "missing_assets" });
  const confirm = button(view, "确认导入 10 个版本");
  await confirm.click();
  await expect(view).toContainText("重新检查素材状态");
  await button(view, "取消操作").click();
  await resume(page);
  await expect(confirm).toBeEnabled();
  expect(await state(page)).toMatchObject({ assets: 0, sizes: [8, 8, 2] });
  await mock(page, { paused: "probe_local_files" });
  await confirm.click();
  await expect(view).toContainText("最终核对");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const state = store.getState();
    state.loadProject(state.project, null);
  });
  await expect(view.getByRole("alert")).toContainText("工程已变化");
  await resume(page);
  await button(view, "重新开始").click();
  await expect(button(view, "选择父目录")).toBeVisible();
  expect(await state(page)).toMatchObject({ assets: 0, history: 0, sizes: [8, 8, 2, 8] });
  await mock(page, { paused: "list_shot_folders" });
  await button(view, "选择父目录").click();
  await expect(view).toContainText("正在读取镜头目录");
  await button(view, "关闭" + title).click();
  await resume(page);
  await expect(view).toHaveCount(0);
  expect(await state(page)).toMatchObject({ assets: 0, history: 0 });
});

test("探测失败、原片丢失或文件变化时整批保持不动，重试后两批只形成一步历史", async ({ page }) => {
  const view = await setup(page, "batch");
  await directory(view, "S01-01").check();
  await mock(page, { fault: "failure" });
  await button(view, "预检导入").click();
  await expect(view.getByRole("alert")).toContainText("探测失败");
  await expect(directory(view, "S01-01")).toBeChecked();
  await mock(page, { fault: "" });
  await button(view, "预检导入").click();
  const confirm = button(view, "确认导入 10 个版本");
  for (const [fault, message] of [
    ["missing", "丢失"],
    ["rename", "素材参数已变化"],
    ["changed", "素材参数已变化"],
  ]) {
    await mock(page, { fault });
    await confirm.click();
    await expect(view.getByRole("alert")).toContainText(message);
    expect(await state(page)).toMatchObject({ assets: 0, history: 0 });
  }
  await mock(page, { fault: "" });
  await confirm.click();
  await expect(view).toHaveCount(0);
  expect(await state(page)).toMatchObject({
    assets: 10,
    history: 1,
    sizes: [8, 8, 2, 8, 8, 8, 2],
    checks: [8, 8, 8, 2],
  });
});

test("窄窗千目录按页访问，键盘跨页选取与文件筛选不误改隐藏项", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 760 });
  const view = await setup(page, "many");
  const first = entry(view, "S1-1");
  await expect(first).toBeVisible();
  await expectFit(view);
  await expect(list(view).getByRole("listitem")).toHaveCount(24);
  await first.press("PageDown");
  const next = entry(view, "S1-25");
  await expect(next).toBeFocused();
  await next.press("Space");
  await next.press("ArrowRight");
  const choose = button(view, "目标镜头 S1-25");
  await expect(choose).toBeFocused();
  await choose.press("Enter");
  const picker = view.getByLabel("搜索镜头、台词或 #镜号");
  await picker.fill("对白 #1000");
  await expect(view.getByRole("option", { name: /对白 1000/ })).toHaveCount(1);
  await picker.press("Escape");
  await expect(picker).toHaveValue("");
  await picker.press("Escape");
  await expect(choose).toBeFocused();
  const files = view.getByLabel("查找文件");
  await view.getByRole("region", { name: "目录设置" }).getByRole("button", { name: "下一页" }).click();
  await expect(view.getByLabel("导入文件 图25.jpg")).toBeFocused();
  await files.fill("图3");
  await view.getByLabel("选中显示的文件").uncheck();
  await files.fill("");
  await expect(view.getByLabel("导入文件 图3.jpg", { exact: true })).not.toBeChecked();
  await expect(view.getByLabel("导入文件 图2.jpg", { exact: true })).toBeChecked();
  await next.press("End");
  const last = entry(view, "S1-1000");
  await expect(last).toBeFocused();
  await last.press("Space");
  await expect(view).toContainText("已选 2 个目录");
  await button(view, "预检导入").click();
  await expect(preview(view).getByRole("option")).toHaveCount(24);
  await expect(button(view, "确认导入 29 个版本")).toBeEnabled();
  await expectFit(view);
  await preview(view).getByRole("option", { selected: true }).press("End");
  await expect(preview(view).getByRole("option", { selected: true })).toContainText("月台 1000");
  await page.setViewportSize({ width: 320, height: 540 });
  await expectFit(view);
  await button(view, "调整映射").click();
  await expect(last).toBeFocused();
  await expectFit(view);
  await expect(directory(view, "S1-1000")).toBeChecked();
});

test("散放文件不能直接导入，空目录可重新选择", async ({ page }) => {
  const view = await setup(page, "empty");
  await expect(view).toContainText("没有可导入的子目录");
  await expect(view).toContainText("已跳过 1 个散放文件");
  await expect(button(view, "更换目录")).toBeEnabled();
  await expect(button(view, "预检导入")).toHaveCount(0);
  expect(await state(page)).toMatchObject({ assets: 0, sizes: [] });
});
