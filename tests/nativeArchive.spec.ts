import { test, expect, type Page } from "@playwright/test";

// Exercise the real desktop dialogs and the Channel contract without native
// pickers. The archive bytes and disk transactions are covered in portable.rs.
async function desktop(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    let id = 0;
    const model = (w.archiveTest = {
      calls: [] as string[],
      options: [] as any[],
      plan: null as any,
      pending: null as any,
      all: [] as any[],
      space: 800,
      missing: 0,
      parent: "/Movies/转交",
      source: "/Movies/原件",
      file: "/Downloads/海岸.vedia.zip",
    });
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback() {
        return ++id;
      },
      unregisterCallback() {},
      convertFileSrc() {
        return "";
      },
      async invoke(cmd: string, data: any) {
        if (cmd === "plugin:event|listen") return data.handler;
        if (cmd === "plugin:event|unlisten") return;
        if (cmd === "plugin:dialog|open") {
          model.options.push(data.options);
          return !data.options.directory
            ? model.file
            : data.options.multiple
              ? [model.source]
              : model.parent;
        }
        if (cmd === "plugin:dialog|message" || cmd === "plugin:dialog|confirm") return true;
        if (cmd === "plan_archive" || cmd === "plan_browser_archive") {
          model.calls.push(cmd);
          const zip = cmd === "plan_browser_archive";
          model.plan = {
            folder: data.parent + "/海岸" + (zip ? ".vedia.zip" : ""),
            bytes: 600,
            available: model.space,
            unused: 1,
            entries: Array.from({ length: 3 }, (_, i) => ({
              source: "/Movies/原件/船" + i + ".png",
              relative: "media/" + i + ".png",
              references: i === 1 ? 2 : 1,
              bytes: 200,
              stamp: "s" + i,
              reason: i < model.missing ? "未在允许的来源中" : null,
            })),
          };
          return model.plan;
        }
        if (["write_archive", "write_browser_archive", "open_browser_archive"].includes(cmd)) {
          model.calls.push(cmd);
          return new Promise((resolve, reject) => {
            const job = { cmd, data, resolve, reject };
            model.pending = job;
            model.all.push(job);
            data.progress.onmessage({
              bytes: 200,
              total: 800,
              completed: 1,
              count: 4,
              name: "船1.png",
            });
          });
        }
        if (cmd === "cancel_archive") {
          if (data.jobId !== model.pending?.data.jobId) throw new Error("错误的任务编号");
          model.calls.push(cmd);
          // Cleanup finishes later than the IPC acknowledgement.
          return;
        }
        if (cmd === "save_project") {
          model.saved = data.path;
          return data.project;
        }
        if (cmd === "open_project") {
          model.calls.push(cmd);
          throw new Error("文件不存在");
        }
      },
    };
  });
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名工程");
}
const dialog = (page: Page) => page.getByRole("dialog", { name: "整理便携工程" });
const button = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true });
async function start(page: Page, zip = true) {
  await page.getByRole("button", { name: "工程管理", exact: true }).click();
  await page.getByRole("button", { name: "整理便携工程", exact: true }).click();
  if (zip) await dialog(page).getByText("工程包 ZIP", { exact: true }).click();
  await button(page, "添加来源目录").click();
  await button(page, "选择目标目录").click();
  await button(page, "预检便携工程").click();
  await expect(dialog(page).getByRole("heading", { name: "核对便携工程" })).toBeVisible();
}

async function calls(page: Page) {
  return page.evaluate(() => (window as any).archiveTest.calls);
}

test("ZIP 预检显示空间和缺失原因，禁止保留离线引用；目录副本需明确同意", async ({ page }) => {
  await desktop(page);
  await page.evaluate(() => Object.assign((window as any).archiveTest, { missing: 1, space: 150 }));
  await start(page);
  const d = dialog(page);
  await expect(d).toContainText("空间不足");
  await expect(d).toContainText("未在允许的来源中");
  await expect(button(page, "生成工程包")).toBeDisabled();
  await expect(d.getByText(/允许保留/)).toHaveCount(0);
  await d.getByLabel("只看未收集项").check();
  await expect(d.getByRole("listitem")).toHaveCount(1);
  await button(page, "调整目录").click();
  await page.evaluate(() => {
    (window as any).archiveTest.space = 2000;
  });
  await button(page, "预检便携工程").click();
  await expect(button(page, "生成工程包")).toBeDisabled();
  await button(page, "调整目录").click();
  await d.getByText("便携文件夹", { exact: true }).click();
  await button(page, "预检便携工程").click();
  await expect(button(page, "确认整理")).toBeDisabled();
  await d.getByLabel(/允许保留 1 个离线引用/).check();
  await button(page, "确认整理").click();
  await expect(d.getByRole("progressbar")).toBeVisible();
  expect(
    await page.evaluate(() => {
      const { data, resolve } = (window as any).archiveTest.pending;
      resolve("/Movies/转交/海岸");
      return data.allowOffline;
    }),
  ).toBe(true);
  await expect(d).toContainText("保留了 1 个离线引用");
  expect(await calls(page)).toEqual([
    "plan_browser_archive",
    "plan_browser_archive",
    "plan_archive",
    "write_archive",
  ]);
  await button(page, "完成").click();
});

test("新工程包只收集预检过的原件，取消期间保持锁定，重试成功不清除当前工程的未保存修改", async ({
  page,
}) => {
  await desktop(page);
  const field = page.getByLabel("工程名称");
  await field.fill("修改中");
  await field.press("Enter");
  await start(page);
  const d = dialog(page);
  await expect(d).toContainText("海岸.vedia.zip");
  await button(page, "生成工程包").click();
  await expect(d.getByRole("progressbar")).toHaveJSProperty("value", 25);
  await expect(d).toContainText("1 / 4");
  await page.keyboard.press("Escape");
  await expect(button(page, "取消整理")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(d).toBeVisible();
  expect(await calls(page)).toEqual([
    "plan_browser_archive",
    "write_browser_archive",
    "cancel_archive",
  ]);
  const input = await page.evaluate(() => {
    const m = (window as any).archiveTest;
    const { data, reject } = m.pending;
    reject({ code: "cancelled", message: "取消" });
    return {
      snapshot: data.project.name,
      folders: data.folders,
      parent: data.parent,
      same: JSON.stringify(data.reviewed) === JSON.stringify(m.plan),
      offline: "allowOffline" in data,
    };
  });
  expect(input).toEqual({
    snapshot: "修改中",
    folders: ["/Movies/原件"],
    parent: "/Movies/转交",
    same: true,
    offline: false,
  });
  await expect(d).toContainText("已取消整理");
  await button(page, "预检便携工程").click();
  await button(page, "生成工程包").click();
  await expect(d.getByRole("progressbar")).toBeVisible();
  await page.evaluate(() => {
    const m = (window as any).archiveTest;
    m.all[0].data.progress.onmessage({ total: 1, bytes: 1, completed: 1, count: 1, name: "旧任务" });
  });
  await expect(d.getByRole("progressbar")).toHaveJSProperty("value", 25);
  await expect(d).not.toContainText("旧任务");
  await page.evaluate(() => {
    (window as any).archiveTest.pending.resolve({
      path: "/Movies/转交/海岸.vedia.zip",
      thumbnails: 1,
      skipped: 1,
    });
  });
  await expect(d).toContainText("1 项预览图未能生成");
  await expect(d).toContainText("原件已保留");
  await button(page, "完成").click();
  await expect(page.getByLabel("尚未保存")).toBeVisible();
  await expect(field).toHaveValue("修改中");
});

test("已预检后发生更改需返回重查，窄窗仍能看到收集及取消操作", async ({ page }) => {
  await desktop(page);
  await page.setViewportSize({ width: 320, height: 540 });
  await start(page);
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved module
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().updateProjectMeta({ name: "改动" });
  });
  await expect(dialog(page)).toContainText("工程已变化");
  await expect(button(page, "生成工程包")).toBeDisabled();
  await expect(button(page, "调整目录")).toBeInViewport();
  await button(page, "调整目录").click();
  await expect(button(page, "预检便携工程")).toBeInViewport();
  await button(page, "取消").click();
  expect(await calls(page)).toEqual(["plan_browser_archive"]);
});

test("打开工程包先选落地目录，取消与校验失败保留当前工程，成功后保存目标为独立 JSON", async ({
  page,
}) => {
  await desktop(page);
  const field = page.getByLabel("工程名称");
  await page.evaluate(() => {
    (window as any).archiveTest.parent = null;
  });
  await page.keyboard.press("Control+o");
  await page.waitForFunction(() => (window as any).archiveTest.options.length === 2);
  expect(await calls(page)).toEqual([]);
  await page.evaluate(() => {
    (window as any).archiveTest.parent = "/Movies/展开";
  });
  await page.keyboard.press("Control+o");
  const progress = page.getByRole("progressbar", { name: /正在校验并展开/ });
  await expect(progress).toHaveAttribute("aria-valuenow", "25");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status")).toContainText("正在取消并清理");
  await page.evaluate(() => {
    (window as any).archiveTest.pending.reject({ code: "cancelled" });
  });
  await expect(page.getByRole("status")).toContainText("已取消打开");
  await page.keyboard.press("Control+o");
  await expect(progress).toBeVisible();
  await page.evaluate(() => {
    (window as any).archiveTest.pending.reject({ code: "invalid_archive", message: "工程包不完整" });
  });
  await expect(page.getByRole("alert")).toContainText("工程包不完整");
  await expect(field).toHaveValue("未命名工程");
  await page.keyboard.press("Control+o");
  await expect(progress).toBeVisible();
  const picked = await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved module.
    const { blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const m = (window as any).archiveTest;
    const { resolve, data } = m.pending;
    resolve({
      project: { ...blankProject(), name: "海岸" },
      path: "/Movies/展开/海岸/project.vedia.json",
    });
    return [m.options[0].filters[0].extensions.includes("zip"), data.path, data.parent];
  });
  expect(picked).toEqual([true, "/Downloads/海岸.vedia.zip", "/Movies/展开"]);
  await expect(field).toHaveValue("海岸");
  await field.fill("海岸终稿");
  await field.press("Enter");
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => (window as any).archiveTest.saved);
  expect(await page.evaluate(() => (window as any).archiveTest.saved)).toBe(
    "/Movies/展开/海岸/project.vedia.json",
  );
  expect(await calls(page)).toEqual([
    "open_browser_archive",
    "cancel_archive",
    "open_browser_archive",
    "open_browser_archive",
  ]);
});
