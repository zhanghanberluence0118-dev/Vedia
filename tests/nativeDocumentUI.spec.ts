import { test, expect, type Page } from "@playwright/test";
import { macDesktop, macEvent, macState } from "./nativeDesktop";

const name = (page: Page) => page.getByRole("textbox", { name: "工程名称" });
const loaded = (page: Page) =>
  expect
    .poll(() => page.evaluate(() => (window as any).vediaMac.listeners("vedia:open-available")))
    .toBe(1);
const sent = (page: Page, path: string) =>
  page.evaluate((path) => (window as any).vediaMac.send(path), path);
const confirmed = (page: Page, n: number) =>
  expect.poll(async () => (await macState(page)).ack.length).toBe(n);
const allow = (page: Page, yes = true) =>
  page.evaluate((yes) => {
    (window as any).vediaMac.confirm = yes;
  }, yes);

test("Finder 冷启动在注册前送来文件，重复唤醒与同时到来的请求只各处理一次", async ({ page }) => {
  const files = ["/Movies/拍摄 #01 + 12%20.vedia.json", "/Movies/正片.vedia"];
  await macDesktop(page, files);
  await page.goto("/");
  await loaded(page);
  await confirmed(page, 2);
  await expect(name(page)).toHaveValue("正片.vedia");
  const host = await macState(page);
  expect(host.ack).toEqual(["initial-0", "initial-1"]);
  expect(host.opened).toEqual(files);
  expect(host.calls).not.toContain("plugin:dialog|open");
  await page.evaluate(() => {
    const h = (window as any).vediaMac;
    h.hold = true;
    h.send("/Movies/第三份.vedia");
    for (let i = 0; i < 12; i++) void h.emit("vedia:open-available");
  });
  await expect.poll(async () => (await macState(page)).opened.length).toBe(3);
  await page.evaluate(() => {
    (window as any).resumeOpen();
  });
  await confirmed(page, 3);
  await expect(name(page)).toHaveValue("第三份.vedia");
  expect((await macState(page)).opened).toHaveLength(3);
});

test("Finder 等待遮挡弹窗、输入法与正在运行的工作，拒绝覆盖后保留当前剪辑", async ({ page }) => {
  await macDesktop(page);
  await page.goto("/");
  await loaded(page);
  await page.getByRole("button", { name: "工程管理" }).click();
  await sent(page, "/Movies/新工程.vedia");
  await expect(page.getByRole("dialog", { name: "工程管理" })).toBeVisible();
  expect((await macState(page)).opened).toHaveLength(0);
  await page.keyboard.press("Escape");
  await confirmed(page, 1);
  await expect(name(page)).toHaveValue("新工程.vedia");
  const field = page.getByRole("textbox", { name: "重命名场次" });
  await page.getByTitle("重命名场次").click();
  await field.fill("傍晚");
  await field.dispatchEvent("compositionstart");
  await sent(page, "/Movies/覆盖.vedia");
  await expect(field).toBeFocused();
  expect((await macState(page)).prompt).toHaveLength(0);
  await field.dispatchEvent("compositionend");
  await confirmed(page, 2);
  await expect(page.getByTitle("重命名场次")).toContainText("傍晚");
  expect((await macState(page)).prompt).toHaveLength(1);
  await allow(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().setBusy("正在处理");
  });
  await sent(page, "/Movies/恢复.vedia");
  await expect(page.getByText("正在处理", { exact: true })).toBeVisible();
  expect((await macState(page)).ack).toHaveLength(2);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().setBusy(null);
  });
  await confirmed(page, 3);
  const host = await macState(page);
  expect(host.opened).toEqual(["/Movies/新工程.vedia", "/Movies/恢复.vedia"]);
  expect(host.prompt).toHaveLength(2);
  await expect(name(page)).toHaveValue("恢复.vedia");
});

test("打开包先选独立目录，取消或失败不切工程，确认后保存到新工程文件", async ({ page }) => {
  await macDesktop(page);
  await page.goto("/");
  await loaded(page);
  await page.evaluate(() => {
    (window as any).vediaMac.parent = null;
  });
  await sent(page, "/Movies/取消.vedia.zip");
  await confirmed(page, 1);
  await expect(name(page)).toHaveValue("未命名工程");
  expect((await macState(page)).opened).toHaveLength(0);
  await page.evaluate(() => {
    (window as any).vediaMac.parent = "/Movies/展开";
  });
  await sent(page, "/Movies/失败.vedia.zip");
  await confirmed(page, 2);
  await expect(page.getByText(/找不到工程/)).toBeVisible();
  await expect(name(page)).toHaveValue("未命名工程");
  await sent(page, "/Movies/异地.vedia.zip");
  await confirmed(page, 3);
  await expect(name(page)).toHaveValue("异地.vedia.zip");
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await macState(page)).saved[0]?.path)
    .toBe("/Movies/展开/原片/剪辑.vedia.json");
  expect((await macState(page)).calls).not.toContain("plugin:dialog|save");
});

test("原生拖放与 Finder 报错都不把工程当成画面，读取期间出现新编辑时不会丢失", async ({ page }) => {
  await macDesktop(page);
  await page.goto("/");
  await loaded(page);
  await page.evaluate(() => (window as any).vediaMac.send(null, "multiple"));
  await confirmed(page, 1);
  await expect(page.getByText(/一次只能打开一份工程/)).toBeVisible();
  await page.evaluate(() => (window as any).vediaMac.send(null, "overflow"));
  await confirmed(page, 2);
  await expect(page.getByText(/打开请求较多/)).toBeVisible();
  await page.evaluate(() => (window as any).vediaMac.send(null, "unsupported"));
  await confirmed(page, 3);
  await expect(page.getByText(/请选择本机/)).toBeVisible();
  const drop = (paths: string[]) =>
    macEvent(page, "tauri://drag-drop", { paths, position: { x: 5, y: 3 } });
  await drop(["/Movies/A.vedia.json", "/Movies/A.mov"]);
  await expect(page.getByText(/请与素材分开拖入/)).toBeVisible();
  await drop(["/Movies/B.vedia.json"]);
  await expect(name(page)).toHaveValue("B.vedia.json");
  await page.evaluate(() => {
    (window as any).vediaMac.hold = true;
  });
  await sent(page, "/Movies/慢速.vedia");
  await expect.poll(async () => (await macState(page)).opened.length).toBe(2);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().updateProjectMeta({ name: "较新的剪辑" });
    (window as any).resumeOpen();
  });
  await confirmed(page, 4);
  await expect(name(page)).toHaveValue("较新的剪辑");
  const host = await macState(page);
  expect(host.calls).not.toContain("probe_local_files");
  expect(host.opened).toEqual(["/Movies/B.vedia.json", "/Movies/慢速.vedia"]);
});

test("原生关闭请求先提交分集改名，拒绝关闭可继续编辑，随后直接保存正确标题", async ({ page }) => {
  await macDesktop(page);
  await page.goto("/");
  await loaded(page);
  await page.getByTitle("重命名本集").click();
  await page.getByRole("textbox", { name: "重命名本集" }).fill("从未保存的标题");
  await macEvent(page, "tauri://close-requested");
  const held = await macState(page);
  expect(held.closed).toBe(0);
  expect(held.prompt).toHaveLength(1);
  await page.keyboard.press("Control+s");
  await expect
    .poll(async () => (await macState(page)).saved[0]?.project.episodes[0].title)
    .toBe("从未保存的标题");
  await macEvent(page, "tauri://close-requested");
  expect((await macState(page)).closed).toBe(1);
});
