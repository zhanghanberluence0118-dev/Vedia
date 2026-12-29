import { expect, test, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const sheet = (page: Page) => page.getByRole("dialog", { name: "导出分镜图" });
const board = (page: Page) => page.getByRole("dialog", { name: "拆分分镜图" });

async function open(page: Page, support = true) {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  // Test contexts must not read or overwrite a developer's system clipboard.
  await page.evaluate((available) => {
    if (!available) {
      Object.defineProperty(navigator, "clipboard", {
        get() {
          throw Error("blocked");
        },
      });
      return;
    }
    const host = window as any;
    host.calls = 0;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        read() {
          throw Error("Unexpected clipboard read");
        },
        async write(items: ClipboardItem[]) {
          host.calls++;
          if (host.rejectCopy) throw new DOMException("blocked", "NotAllowedError");
          if (host.waitCopy) await new Promise((r) => (host.finishCopy = r));
          host.picture = await items[0].getType("image/png");
        },
      },
    });
  }, support);
  await button(page, "其他导出格式").click();
  await page.getByRole("menuitem", { name: "分镜图 PNG" }).click();
  await button(page, "纯画面").click();
  await expect(sheet(page).getByRole("img")).toBeVisible({ timeout: 16000 });
}

async function paste(page: Page, kind: "image" | "double" | "text" | "bad" = "image") {
  return page.evaluate((kind) => {
    const data = new DataTransfer();
    const picture = (window as any).picture;
    if (kind === "text") {
      data.setData("text/plain", "不要加载远端图片");
      data.setData("text/html", '<img src="https://invalid.example/ignore.png">');
    } else {
      data.items.add(
        new File(kind === "bad" ? ["不是图片"] : [picture], "image.png", { type: "image/png" }),
      );
      if (kind === "double") data.items.add(new File([picture], "2.png", { type: "image/png" }));
    }
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    document.activeElement!.dispatchEvent(event);
    return event.defaultPrevented;
  }, kind);
}

test("复制整个预览，粘贴后即可方向键选格，文字框和更换前的命名不受干扰", async ({ page }) => {
  const remote: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("invalid.example")) remote.push(r.url());
  });
  await open(page);
  const copy = button(page, "复制整张分镜图");
  await copy.focus();
  await page.keyboard.press("Control+c");
  await expect(sheet(page).getByText(/已复制分镜图 · 2560 × 1440/)).toBeVisible({ timeout: 10000 });
  const identical = await sheet(page)
    .getByRole("img")
    .evaluate(async (img) => {
      const copied = new Uint8Array(await (window as any).picture.arrayBuffer());
      const preview = new Uint8Array(await (await fetch((img as HTMLImageElement).src)).arrayBuffer());
      return copied.length === preview.length && copied.every((n, i) => n === preview[i]);
    });
  expect(identical).toBe(true);
  await button(page, "返回剪辑").click();
  await button(page, "工程管理").click();
  await button(page, "拆分分镜图").click();
  await expect(board(page)).toBeVisible();
  expect(await paste(page, "text")).toBe(false);
  expect(await paste(page, "double")).toBe(true);
  await expect(board(page)).toContainText("请一次选择一张分镜图");
  expect(await paste(page)).toBe(true);
  await expect(board(page)).toContainText("1280 × 720");
  await expect(button(page, "第 1 格")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(button(page, "第 2 格")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(button(page, "加入 3 格")).toBeEnabled();
  const title = board(page).getByLabel("场次名称");
  await title.fill("自定场名");
  expect(await paste(page, "text")).toBe(false);
  expect(await paste(page)).toBe(false);
  await button(page, "第 2 格").focus();
  expect(await paste(page, "bad")).toBe(true);
  await expect(board(page).getByRole("alert")).toBeVisible();
  await expect(button(page, "加入 3 格")).toBeEnabled();
  await button(page, "第 2 格").focus();
  expect(await paste(page)).toBe(true);
  await expect(button(page, "加入 4 格")).toBeEnabled();
  await expect(title).toHaveValue("自定场名");
  await button(page, "取消").click();
  expect(remote).toEqual([]);
  expect(
    await page.evaluate(async () => {
      const { useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
      return s.getState().undoStack.length;
    }),
  ).toBe(0);
});

test("剪贴板拒绝授权仍能导出，复制中保留焦点，迟到的提示不覆盖另一页", async ({ page }) => {
  await open(page);
  const copy = button(page, "复制整张分镜图");
  await page.evaluate(() => {
    (window as any).rejectCopy = true;
  });
  await copy.click();
  await expect(sheet(page).getByRole("alert")).toContainText("无法复制图片");
  await expect(button(page, "导出 PNG")).toBeEnabled();
  await page.evaluate(() => {
    const w = window as any;
    w.rejectCopy = false;
    w.waitCopy = true;
  });
  await copy.focus();
  await page.keyboard.press("Enter");
  await expect(copy).toHaveAttribute("aria-busy", "true");
  await expect(copy).toBeFocused();
  await page.keyboard.press("Control+c");
  expect(await page.evaluate(() => (window as any).calls)).toBe(2);
  await button(page, "图文").click();
  await expect(sheet(page).getByRole("img")).toBeVisible();
  await page.evaluate(() => (window as any).finishCopy());
  await expect(copy).toBeEnabled();
  await expect(sheet(page).locator("footer")).not.toContainText("已复制");
  await expect(sheet(page).locator("footer")).not.toContainText("无法复制");
});

test("受限环境只保留文件导出，320 像素窗口操作区不越界", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 572 });
  await open(page, false);
  await expect(button(page, "复制整张分镜图")).toHaveCount(0);
  await expect(button(page, "导出 PNG")).toBeInViewport();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "导出 PNG").click(),
  ]);
  expect(download.suggestedFilename()).toBe("晚潮-分镜图-纯画面.png");
});
