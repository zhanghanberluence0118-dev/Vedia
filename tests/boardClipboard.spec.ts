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

const pasted = (page: Page) => page.getByRole("dialog", { name: "粘贴画面" });
async function fileOnClipboard(page: Page) {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  await page.evaluate(async () => {
    (window as any).picture = await (await fetch("/samples/late-tide/media/still2.png")).blob();
  });
}
async function current(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore: s, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const { project, undoStack, selectedShotId } = s.getState();
    const shot = project.episodes[0].scenes[0].shots[0];
    return {
      takes: shot.picture_takes.length,
      active: shot.active_picture_id,
      counts: project.assets.length,
      history: undoStack.length,
      lengths: assembleEpisode(project).map((s) => s.duration_us),
      selectedShotId,
    };
  });
}

test("工作台粘贴先预览单图，确认后只增加一个候选，焦点、时长、撤销和重做正确", async ({ page }) => {
  await fileOnClipboard(page);
  const before = await current(page);
  expect(await paste(page)).toBe(true);
  await expect(pasted(page)).toBeVisible();
  await expect(button(page, "整张图片")).toBeFocused();
  await expect(pasted(page).getByRole("img")).toHaveAccessibleName("粘贴画面预览");
  await expect(pasted(page).getByLabel("加入方式")).toHaveValue("versions");
  expect(await current(page)).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(pasted(page)).toHaveCount(0);
  expect(await current(page)).toEqual(before);
  expect(await paste(page)).toBe(true);
  await expect(button(page, "加入画面")).toBeEnabled();
  await page.keyboard.press("Control+Enter");
  await expect(pasted(page)).toHaveCount(0);
  const after = { ...before, counts: before.counts + 1, takes: before.takes + 1, history: 1 };
  expect(await current(page)).toEqual(after);
  await page.keyboard.press("Control+z");
  await expect.poll(() => current(page)).toEqual(before);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => current(page)).toEqual(after);
});

test("工作台接收整张分镜图，切换粘贴方式保留目标和跳过格，三镜一起撤销", async ({ page }) => {
  await open(page);
  await button(page, "复制整张分镜图").click();
  await expect(sheet(page).getByText(/已复制分镜图/)).toBeVisible({ timeout: 12000 });
  await button(page, "返回剪辑").click();
  const before = await current(page);
  expect(await paste(page)).toBe(true);
  const mode = pasted(page).getByLabel("加入方式");
  await expect(button(page, "第 1 格")).toBeFocused();
  await expect(button(page, "拆成多格")).toHaveAttribute("aria-pressed", "true");
  await expect(pasted(page)).toContainText("识别到 2 行 2 列");
  await expect(mode).toHaveValue("scene");
  await button(page, "第 4 格").click();
  await mode.selectOption("following");
  await button(page, "整张图片").click();
  await expect(mode).toHaveValue("versions");
  await expect(pasted(page).locator("footer")).toContainText("2560 × 1440");
  await mode.selectOption("scene");
  await button(page, "拆成多格").click();
  await expect(mode).toHaveValue("following");
  await expect(button(page, "第 4 格")).toHaveAttribute("aria-pressed", "false");
  await expect(pasted(page).locator("footer")).toContainText("1280 × 720");
  for (const width of [1440, 1100, 680, 390, 320]) {
    await page.setViewportSize({ width, height: width < 700 ? 600 : 820 });
    await expect(button(page, "加入 3 格")).toBeInViewport();
    await expect
      .poll(() =>
        pasted(page).evaluate((el) =>
          [el, ...el.querySelectorAll(".board-body, .board-options, footer")].every(
            (node) => node.scrollWidth <= node.clientWidth + 1,
          ),
        ),
      )
      .toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, "加入 3 格").click();
  await expect(pasted(page)).toHaveCount(0);
  const after = await current(page);
  expect(after).toEqual({ ...before, counts: before.counts + 3, takes: before.takes + 1, history: 1 });
  await page.keyboard.press("Control+z");
  await expect.poll(() => current(page)).toEqual(before);
});

test("输入法、文本、系统弹窗与忙碌状态优先，换工程后过期粘贴失效", async ({ page }) => {
  await fileOnClipboard(page);
  const name = page.getByLabel("工程名称");
  await name.focus();
  expect(await paste(page)).toBe(false);
  await name.press("Enter");
  await button(page, "工程管理").click();
  expect(await paste(page)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await paste(page, "text")).toBe(false);
  await page.evaluate(async () => {
    const { useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
    s.getState().setBusy("正在读取工程");
  });
  expect(await paste(page)).toBe(false);
  await page.evaluate(async () => {
    const { useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
    s.getState().setBusy(null);
    document.activeElement!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  expect(await paste(page)).toBe(false);
  await page.evaluate(() =>
    document.activeElement!.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  expect(await paste(page, "double")).toBe(true);
  await expect(page.getByText("请一次粘贴一张图片。")).toBeVisible();
  await expect(pasted(page)).toHaveCount(0);
  expect(await paste(page)).toBe(true);
  await expect(button(page, "加入画面")).toBeEnabled();
  await page.evaluate(async () => {
    const { useWorkbenchStore: s, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    s.getState().loadProject(blankProject(), null);
  });
  await expect(pasted(page)).toHaveCount(0);
  expect(await current(page)).toMatchObject({ history: 0, counts: 0, takes: 0 });
});
