import { expect, test, type Page } from "@playwright/test";
import { statSync } from "node:fs";

const name = (page: Page) => page.getByLabel("工程名称");
const menu = (page: Page) => page.getByRole("button", { name: "工程管理" });
const saved = "已收到文件";

function inventory(page: Page) {
  return page.evaluate(async () => {
    const { transaction, stores, drafts, media, documents, chunks } =
      await import("/src/lib/browserRecoveryDatabase.ts");
    return transaction(stores, "readonly", (tx: IDBTransaction) => {
      const rows = tx.objectStore(drafts).getAll(),
        docs = tx.objectStore(documents).count(),
        files = tx.objectStore(media).count(),
        parts = tx.objectStore(chunks).count();
      return () => ({
        names: rows.result.map((row) => row.project.name),
        documents: docs.result,
        files: files.result,
        parts: parts.result,
      });
    });
  });
}
const empty = { names: [], documents: 0, files: 0, parts: 0 };

function flush(page: Page) {
  return page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
  });
}

test("导入的画面、配音与备用剪辑可在重载后恢复，收到工程包后才清除草稿", async ({ page }) => {
  await page.goto("/");
  await expect(name(page)).toBeVisible();
  const paths = ["1.mp4", "2.jpg", "tick.wav"].map((file) => "public/samples/last-train/media/" + file);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.id = "recovery-fixtures";
    input.hidden = true;
    document.body.append(input);
  });
  await page.locator("#recovery-fixtures").setInputFiles(paths);
  const before = await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const { importBrowserFiles } = await import("/src/lib/browserMedia.ts");
    const input = document.querySelector<HTMLInputElement>("#recovery-fixtures")!;
    const files = Array.from(input.files!);
    input.remove();
    const state = store.getState,
      shotId = state().selectedShotId;
    const pictures = await importBrowserFiles(files.slice(0, 2));
    state().attachAssetsToShot(shotId, "picture", pictures);
    const sound = await importBrowserFiles(files.slice(2));
    state().attachAssetsToShot(shotId, "voice", sound);
    state().saveCut("含备选");
    state().updateProjectMeta({ name: "本机副本" });
    return state().project.assets.map((a: { source_path: string }) => a.source_path);
  });
  await expect
    .poll(() => inventory(page), { timeout: 12_000 })
    .toMatchObject({ names: ["本机副本"], documents: 1 });
  await expect.poll(async () => (await inventory(page)).files).toBeGreaterThanOrEqual(5);
  const first = await inventory(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    const payloads: string[] = [];
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "media" || this.name === "chunks") payloads.push(this.name);
      return put.apply(this, args);
    };
    Object.assign(window, { payloads });
  });
  await name(page).fill("新的片名");
  await name(page).press("Enter");
  await flush(page);
  await expect.poll(() => inventory(page)).toEqual({ ...first, names: ["新的片名"] });
  expect(await page.evaluate(() => (window as any).payloads)).toEqual([]);
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await menu(page).click();
  await page.getByRole("button", { name: "恢复副本", exact: true }).click();
  await expect(name(page)).toHaveValue("新的片名");
  const after = await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const { getBrowserBlob } = await import("/src/lib/browserMedia.ts");
    const p = store.getState().project;
    type FileRef = { source_path: string; thumbnail_path: string };
    return {
      paths: p.assets.map((a: FileRef) => a.source_path),
      sizes: p.assets.map((a: FileRef) => getBrowserBlob(a.source_path)?.size),
      posters: p.assets.every((a: FileRef) =>
        getBrowserBlob(a.thumbnail_path)?.type.startsWith("image/"),
      ),
      cuts: p.episodes[0].cuts.map((c: { name: string }) => c.name),
      takes: p.episodes[0].scenes[0].shots[0].picture_takes.length,
    };
  });
  expect(after).toMatchObject({
    sizes: paths.map((p) => statSync(p).size),
    posters: true,
    cuts: ["含备选"],
    takes: 2,
  });
  expect(after.paths.every((url: string) => url.startsWith("blob:") && !before.includes(url))).toBe(
    true,
  );
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.keyboard.press("Control+s"),
  ]);
  expect(download.suggestedFilename()).toContain("新的片名");
  await expect(page.getByRole("button", { name: saved })).toBeVisible();
  expect(await inventory(page)).toEqual({ ...first, names: ["新的片名"] });
  await page.getByRole("button", { name: saved }).click();
  await expect.poll(() => inventory(page)).toEqual(empty);
});

test("关闭前刷新最后一次修改，撤销、拒绝切换与确认新建分别保留正确的版本", async ({ page }) => {
  await page.goto("/");
  await name(page).fill("原始草稿");
  await name(page).press("Enter");
  await flush(page);
  await expect.poll(() => inventory(page)).toMatchObject({ names: ["原始草稿"] });
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().undo();
  });
  await expect.poll(() => inventory(page)).toEqual(empty);
  await name(page).fill("来不及停笔");
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await menu(page).click();
  await expect(page.getByRole("dialog").getByText("来不及停笔", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "恢复副本", exact: true }).click();
  await expect(name(page)).toHaveValue("来不及停笔");
  await menu(page).click();
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "新建空白工程" }).click();
  expect(await inventory(page)).toMatchObject({ names: ["来不及停笔"] });
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "新建空白工程" }).click();
  await expect.poll(() => inventory(page)).toEqual(empty);
  await flush(page);
  expect(await inventory(page)).toEqual(empty);
});

test("示例素材只记录目录键，恢复为可用画面，删除草稿需二次确认", async ({ page }) => {
  await page.goto("/?example=late-tide");
  await expect(name(page)).toHaveValue("晚潮");
  expect(await inventory(page)).toEqual(empty);
  await name(page).fill("晚潮修订");
  await name(page).press("Enter");
  await flush(page);
  await expect.poll(() => inventory(page)).toEqual({ ...empty, names: ["晚潮修订"], documents: 1 });
  page.once("dialog", (d) => d.accept());
  await page.goto("/");
  await menu(page).click();
  await page.getByRole("button", { name: "恢复副本", exact: true }).click();
  await expect(name(page)).toHaveValue("晚潮修订");
  const paths = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const { examplePath } = await import("/src/lib/example.ts");
    return useWorkbenchStore
      .getState()
      .project.assets.map((a: { source_path: string }) => examplePath(a.source_path));
  });
  expect(paths.length).toBeGreaterThan(0);
  expect(paths.every((p: string) => p?.startsWith("late-tide/media/"))).toBe(true);
  page.once("dialog", (d) => d.accept());
  await page.reload();
  await menu(page).click();
  await page.getByTitle("删除草稿").click();
  expect(await inventory(page)).toMatchObject({ names: ["晚潮修订"] });
  await page.getByRole("button", { name: "确认删除草稿" }).click();
  await expect.poll(() => inventory(page)).toEqual(empty);
});

test("没有本机存储权限时可正常浏览，首次编辑后才提示并允许手动保存", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", {
      get() {
        throw new DOMException("Storage denied", "SecurityError");
      },
    });
  });
  await page.goto("/");
  await expect(name(page)).toBeVisible();
  await menu(page).click();
  await expect(page.getByRole("dialog", { name: "工程管理" })).toBeVisible();
  await expect(page.getByText(/恢复.*不可用|恢复存储异常/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await name(page).fill("单页工程");
  await name(page).press("Enter");
  await expect(page.getByRole("alert")).toContainText("手动保存");
  const [file] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  expect(file.suggestedFilename()).toContain("单页工程");
  expect(errors).toEqual([]);
});

test("首屏从两份同名草稿中恢复最新版本，取消切换保留当前编辑", async ({ page }) => {
  await page.goto("/");
  const resume = page.getByRole("button", { name: /^恢复草稿/ });
  const all = page.getByRole("button", { name: "查看全部 2 份草稿" });
  const aspect = page.getByLabel("画幅比例", { exact: true });
  await expect(name(page)).toBeVisible();
  await expect(resume).toHaveCount(0);
  const title = "海边的一天 · 同名工程 ".repeat(6).trim();
  for (const ratio of ["16:9", "1:1"]) {
    await name(page).fill(title);
    await name(page).press("Enter");
    await aspect.selectOption(ratio);
    await flush(page);
    await expect.poll(async () => (await inventory(page)).documents).toBe(ratio === "16:9" ? 1 : 2);
    page.once("dialog", (d) => d.accept());
    await page.reload();
    await expect(resume).toContainText(title);
  }
  await expect(all).toBeVisible();
  await expect(resume.locator("time")).toBeVisible();
  await page.setViewportSize({ width: 340, height: 690 });
  for (const action of [resume, all, page.getByRole("button", { name: "打开示例《末班车》" })]) {
    await expect(action).toBeInViewport({ ratio: 0.98 });
  }
  await all.press("Enter");
  const home = page.getByRole("dialog", { name: "工程管理" });
  await expect(home.getByRole("button", { name: "恢复副本" })).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(home).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 780 });
  await name(page).fill("另一个未存工程");
  page.once("dialog", (d) => d.dismiss());
  await resume.click();
  await expect(name(page)).toHaveValue("另一个未存工程");
  await expect(all).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await resume.click();
  await expect(name(page)).toHaveValue(title);
  await expect(aspect).toHaveValue("1:1");
  await expect(all).toHaveCount(0);
  await expect.poll(async () => (await inventory(page)).names).toEqual([title, title]);
  await expect(page.getByTitle("尚未保存")).toBeVisible();
});
