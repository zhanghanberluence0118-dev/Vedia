import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { packPortable, unpackPortable } from "../src/lib/portable";
import type { Project } from "../src/types/vedia";

// Keep filechooser interception enabled across navigations. Chromium arms it
// asynchronously on the first listener. A synchronous Ctrl+O can beat that
// round-trip if interception is enabled and removed for each individual pick.
test.beforeEach(({ page }) => {
  page.on("filechooser", () => {});
});

const root = "public/samples/late-tide";
async function tide(): Promise<Project> {
  return JSON.parse(await readFile(join(root, "project.vedia.json"), "utf8"));
}
async function save(page: Page, path: string, shortcut = true) {
  const waiting = page.waitForEvent("download");
  if (shortcut) await page.keyboard.press("Control+s");
  else {
    await page.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: /保存工程/ }).click();
  }
  const download = await waiting;
  await download.saveAs(path);
  return download.suggestedFilename();
}
async function choose(page: Page, path: string) {
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.keyboard.press("Control+o"),
  ]);
  expect(picker.isMultiple()).toBe(false);
  await picker.setFiles(path);
}
async function inspect(page: Page) {
  return page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const s = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    const p = s.project;
    return {
      name: p.name,
      edits: s.undoStack.length,
      busy: s.busyLabel,
      first: p.episodes[0].scenes[0].shots[0].active_picture_id,
      files: p.assets.map((a: { source_path: string; thumbnail_path: string | null }) => [
        a.source_path,
        a.thumbnail_path,
      ]),
    };
  });
}
const name = (page: Page) => page.getByLabel("工程名称");

test("浏览器下载的工程包含所有候选、缩略图和声音，重开可再剪、再存、再打开", async ({ page }, info) => {
  await page.goto("/?example=late-tide");
  await expect(name(page)).toHaveValue("晚潮");
  await page.keyboard.press("2");
  await name(page).fill("成片 / 北海道");
  await name(page).press("Enter");
  const cut = await inspect(page);
  const path = info.outputPath("剪辑.vedia.zip");
  expect(await save(page, path, false)).toBe("成片 _ 北海道.vedia.zip");
  await expect(page.getByTitle("尚未保存")).toHaveCount(1);
  await page.getByRole("button", { name: "已收到文件" }).click();
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
  const packed = await unpackPortable(new Blob([await readFile(path)]));
  const original = await tide();
  expect(packed.project.assets).toHaveLength(original.assets.length);
  expect(packed.project.episodes[0].scenes[0].shots[0].active_picture_id).toEqual(cut.first);
  for (const [i, a] of packed.project.assets.entries()) {
    const asset = original.assets[i];
    for (const field of ["source_path", "thumbnail_path"] as const) {
      const old = asset[field],
        entry = a[field];
      if (!old) {
        expect(entry).toBeNull();
        continue;
      }
      const bytes = Buffer.from(await packed.files.get(entry!)!.arrayBuffer());
      expect(bytes.equals(await readFile(join(root, old)))).toBe(true);
    }
  }
  await page.goto("/");
  await expect(name(page)).toHaveValue("未命名 AI 短剧");
  await choose(page, path);
  await expect(name(page)).toHaveValue("成片 / 北海道");
  await expect.poll(() => inspect(page)).toMatchObject({ first: cut.first, edits: 0, busy: null });
  const current = await inspect(page);
  expect(current.files.flat().every((f: string | null) => f === null || f.startsWith("blob:"))).toBe(
    true,
  );
  await expect(page.getByLabel("节目监视器").locator("img").first()).toHaveJSProperty("complete", true);
  await page.keyboard.press("1");
  const updated = await inspect(page);
  expect(updated.first).not.toBe(cut.first);
  const path2 = info.outputPath("改剪.vedia.zip");
  await save(page, path2);
  await page.getByRole("button", { name: "已收到文件" }).click();
  await choose(page, path2);
  await expect.poll(() => inspect(page)).toMatchObject({ first: updated.first, edits: 0, busy: null });
  const reopened = await inspect(page);
  expect(reopened.files[0][0]).not.toBe(current.files[0][0]);
  await expect
    .poll(() =>
      page.evaluate(async (source: string) => {
        // @ts-expect-error Browser-resolved Vite module.
        return !!(await import("/src/lib/browserMedia.ts")).getBrowserBlob(source);
      }, current.files[0][0]),
    )
    .toBe(false);
});

test("错误工程和被拒绝的替换不修改当前剪辑，取消选择器后可再次打开", async ({ page }, info) => {
  await page.goto("/?example=late-tide");
  await expect(name(page)).toHaveValue("晚潮");
  await page.keyboard.press("2");
  const edited = await inspect(page);
  const path = info.outputPath("损坏.vedia.zip");
  const original = await tide();
  const bad = await packPortable(original, async (path) =>
    path === original.assets.at(-1)?.source_path
      ? new Blob(["#EXTM3U\nhttps://example.invalid/track"], { type: "audio/wav" })
      : new Blob([await readFile(join(root, path))]),
  );
  await writeFile(path, new Uint8Array(await bad.arrayBuffer()));
  await choose(page, path);
  await expect(page.getByRole("alert")).toContainText("素材类型不符");
  expect(await inspect(page)).toEqual(edited);
  await page.getByRole("button", { name: "关闭通知" }).click();
  const broken = info.outputPath("未完成.vedia.json");
  await writeFile(broken, '{"name":"损坏"}');
  await choose(page, broken);
  await expect(page.getByRole("alert")).toContainText("v2");
  expect(await inspect(page)).toEqual(edited);
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.keyboard.press("Control+o"),
  ]);
  await picker.setFiles([]);
  await expect.poll(() => inspect(page)).toEqual(edited);
  page.once("dialog", async (dialog) => {
    await dialog.dismiss();
  });
  await choose(page, join(root, "project.vedia.json"));
  await expect.poll(() => inspect(page)).toEqual(edited);
  await expect(page.locator('input[type="file"]')).toHaveCount(0);
});

test("单独的工程说明仅保留剪点和文件名，不使用其中的地址或缩略图请求网络", async ({ page }, info) => {
  await page.goto("/");
  await expect(name(page)).toHaveValue("未命名 AI 短剧");
  const requests: string[] = [];
  await page.route("**/should-not-load/**", (r) => {
    requests.push(r.request().url());
    return r.abort();
  });
  const project = await tide();
  project.assets.forEach((a, i) => {
    a.source_path = i === 0 ? "https://example.invalid/should-not-load/clip" : "/should-not-load/video";
    a.thumbnail_path = "/should-not-load/still.png";
  });
  const path = info.outputPath("外来工程.json");
  await writeFile(path, JSON.stringify(project));
  await choose(page, path);
  await expect(name(page)).toHaveValue("晚潮");
  const opened = await inspect(page);
  expect(
    opened.files.every(
      ([f, t]: [string, string | null]) => f.startsWith("offline://asset/") && t === null,
    ),
  ).toBe(true);
  await page.keyboard.press("2");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("alert")).toContainText("缺少素材");
  expect((await inspect(page)).edits).toBe(1);
  expect(requests).toEqual([]);
});

test("取消等待中的打包会立即交还编辑器，迟到的结果不触发下载", async ({ page }, info) => {
  await page.goto("/?example=late-tide");
  await expect(name(page)).toHaveValue("晚潮");
  await page.keyboard.press("2");
  const before = await inspect(page);
  const downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  let resume!: () => void;
  const slow = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/src/lib/browserProject.ts*", async (route) => {
    await slow;
    await route.continue();
  });
  try {
    await page.keyboard.press("Control+s");
    const cancel = page.getByTitle("取消 (Esc)");
    await expect(cancel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect.poll(() => inspect(page)).toEqual(before);
    await page.keyboard.press("Control+s");
    await cancel.click();
    await expect.poll(() => inspect(page)).toEqual(before);
  } finally {
    resume();
  }
  await name(page).fill("改剪");
  await name(page).press("Enter");
  await save(page, info.outputPath("改剪.vedia.zip"));
  expect(downloads).toEqual(["改剪.vedia.zip"]);
  await page.keyboard.press("1");
  await expect(page.getByRole("button", { name: "已收到文件" })).toHaveCount(0);
  await expect(page.getByTitle("尚未保存")).toBeVisible();
});

async function mediaPanel(page: Page) {
  await page.getByRole("button", { name: "工程管理", exact: true }).click();
  await page.getByRole("button", { name: "素材管理", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "素材管理" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("混合批量重连图片与声音保留原有定格长度，整批撤销后再做仍可完整打包", async ({ page }, info) => {
  const original = await tide();
  await page.goto("/");
  await expect(name(page)).toHaveValue("未命名 AI 短剧");
  await choose(page, join(root, "project.vedia.json"));
  await expect(name(page)).toHaveValue("晚潮");
  const offline = await inspect(page);
  const panel = await mediaPanel(page);
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    panel.getByRole("button", { name: "批量重连" }).click(),
  ]);
  expect(picker.isMultiple()).toBe(true);
  await picker.setFiles(original.assets.map((a) => join(root, a.source_path)));
  await expect(panel.getByRole("checkbox", { checked: true })).toHaveCount(original.assets.length);
  expect(await inspect(page)).toEqual(offline);
  await panel.getByRole("button", { name: "确认重连 10 项" }).click();
  await expect(panel).toBeHidden();
  const online = await inspect(page);
  expect(online.edits).toBe(1);
  expect(online.files.every(([f]: string[]) => f.startsWith("blob:"))).toBe(true);
  await page.keyboard.press("Control+z");
  expect(await inspect(page)).toEqual(offline);
  await page.keyboard.press("Control+Shift+z");
  expect(await inspect(page)).toEqual(online);
  const path = info.outputPath("素材重连.vedia.zip");
  await save(page, path);
  const { project } = await unpackPortable(new Blob([await readFile(path)]));
  expect(project.assets.map((a) => a.duration_us)).toEqual(original.assets.map((a) => a.duration_us));
  expect(project.episodes).toEqual(original.episodes);
});

test("重连不猜测同名文件，预检返回或放弃会回收暂存的本地预览", async ({ page }) => {
  await page.goto("/");
  await expect(name(page)).toHaveValue("未命名 AI 短剧");
  await choose(page, join(root, "project.vedia.json"));
  await expect(name(page)).toHaveValue("晚潮");
  const offline = await inspect(page);
  const panel = await mediaPanel(page);
  await page.evaluate(() => {
    const during = new Set<string>();
    const create = URL.createObjectURL;
    const release = URL.revokeObjectURL;
    URL.createObjectURL = (blob) => {
      const url = create.call(URL, blob);
      during.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      during.delete(url);
      release.call(URL, url);
    };
    Object.assign(window, { relayed: during });
  });
  const live = () => page.evaluate(() => (window as any).relayed.size);
  const file = {
    name: "still1.png",
    mimeType: "image/png",
    buffer: await readFile(join(root, "media/still1.png")),
  };
  const [many] = await Promise.all([
    page.waitForEvent("filechooser"),
    panel.getByRole("button", { name: "批量重连" }).click(),
  ]);
  await many.setFiles([file, file, { ...file, name: "still2.png" }]);
  await expect(panel.getByText(/多个同名文件/)).toBeVisible();
  await expect(panel.getByRole("checkbox", { checked: true })).toHaveCount(1);
  expect(await live()).toBeGreaterThan(0);
  await panel.getByRole("button", { name: "返回素材列表" }).click();
  await expect.poll(live).toBe(0);
  const [one] = await Promise.all([
    page.waitForEvent("filechooser"),
    panel.getByRole("button", { name: "重新指定" }).click(),
  ]);
  await one.setFiles(file);
  await expect(panel.getByRole("button", { name: "确认重连 1 项" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect.poll(live).toBe(0);
  expect(await inspect(page)).toEqual(offline);
});
