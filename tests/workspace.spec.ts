import { expect, test, type Page } from "@playwright/test";
import { defaultLayout, readLayout, resolveLayout, resizePanel, layoutKey } from "../src/lib/layout";

test("异常偏好、极端宽度和窄屏抽屉保持有效尺寸", () => {
  expect(readLayout("{broken")).toEqual({ sidebar: {}, inspector: {}, timeline: {} });
  const prefs = readLayout(
    JSON.stringify({
      sidebar: { size: 4000 },
      inspector: { size: 1000 },
      timeline: { size: -19, hidden: "no" },
    }),
  );
  expect(prefs).toEqual({ sidebar: { size: 400 }, inspector: { size: 480 }, timeline: { size: 216 } });
  let smallestCanvas = Infinity;
  for (let width = 320; width <= 2304; width++) {
    const viewport = { width, height: 720 };
    const g = resolveLayout(prefs, viewport);
    if (width >= 980) {
      smallestCanvas = Math.min(smallestCanvas, width - g.sidebar.size - g.inspector.size - 2);
      const pixels = g.sidebar.size - 26;
      const changed = resolveLayout(resizePanel(prefs, viewport, "sidebar", pixels), viewport);
      if (changed.sidebar.size !== pixels || changed.inspector.size !== g.inspector.size)
        throw Error(JSON.stringify({ width, g, changed, pixels }));
    }
  }
  expect(smallestCanvas).toBeGreaterThanOrEqual(380);
  const small = resolveLayout(prefs, { width: 390, height: 844 }, "sidebar");
  expect(small.sidebar).toMatchObject({ mode: "overlay", visible: true });
  expect(small.inspector).toMatchObject({ mode: "overlay", visible: false });
  expect(small.timeline.mode).toBe("docked");
});

async function load(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await expect(page.locator("header")).toBeVisible();
}
const divider = (page: Page, name: string) => page.getByRole("separator", { name });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("分隔线支持鼠标、Esc 取消、双击还原、键盘细调，重启保留偏好且不污染剪辑", async ({ page }) => {
  await load(page);
  const initial = resolveLayout(defaultLayout(), { width: 1440, height: 900 });
  const left = divider(page, "分镜列表宽度");
  const right = divider(page, "检查器宽度");
  const bottom = divider(page, "时间线高度");
  await expect(left).toHaveAttribute("aria-valuenow", String(initial.sidebar.size));
  const rect = (await left.boundingBox())!;
  const x = rect.x + rect.width / 2,
    y = rect.y + 90;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 56, y + 4, { steps: 3 });
  await expect(left).toHaveAttribute("aria-valuenow", String(initial.sidebar.size + 56));
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(left).toHaveAttribute("aria-valuenow", String(initial.sidebar.size));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 48, y, { steps: 4 });
  await page.mouse.up();
  await expect(left).toHaveAttribute("aria-valuenow", String(initial.sidebar.size + 48));
  await right.press("ArrowLeft");
  await right.press("Alt+ArrowRight");
  await expect(right).toHaveAttribute("aria-valuenow", String(initial.inspector.size + 11));
  await bottom.press("Shift+ArrowUp");
  await expect(bottom).toHaveAttribute("aria-valuenow", String(initial.timeline.size + 40));
  await expect(page.getByRole("button", {name:/^撤销/})).toBeDisabled();
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
  await page.reload();
  await expect(left).toHaveAttribute("aria-valuenow", String(initial.sidebar.size + 48));
  await left.dblclick();
  await expect(left).toHaveAttribute("aria-valuenow", String(initial.sidebar.size));
  await page.keyboard.press("Control+Alt+0");
  await expect(right).toHaveAttribute("aria-valuenow", String(initial.inspector.size));
  await expect(bottom).toHaveAttribute("aria-valuenow", String(initial.timeline.size));
  await expect(page.locator("html")).not.toHaveAttribute("data-resizing");
});

test("隐藏面板后快捷查找会重新展开，字幕和审片都能召回检查器", async ({ page }) => {
  await load(page);
  await button(page, "分镜列表").click();
  await button(page, "检查器").click();
  await expect(page.getByLabel("查找分镜")).toBeHidden();
  await page.reload();
  await expect(button(page, "分镜列表")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Control+f");
  await expect(page.getByLabel("查找分镜")).toBeFocused();
  await page.getByLabel("查找分镜").blur();
  await page
    .getByRole("button", { name: /审片 \d/ })
    .first()
    .click();
  await expect(page.getByLabel("导演审片")).toBeVisible();
  await button(page, "检查器").click();
  await page.keyboard.press("Control+Alt+2");
  await expect(page.getByLabel("导演审片")).toBeVisible();
  await button(page, "时间线").click();
  await expect(divider(page, "时间线高度")).toHaveCount(0);
  await page.keyboard.press("Control+Alt+3");
  await expect(divider(page, "时间线高度")).toBeVisible();
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), layoutKey)).not.toBeNull();
});

test("窄窗只打开一个抽屉，焦点返回发起按钮，恢复宽度不会覆盖原宽度", async ({ page }) => {
  await load(page, 1440, 900);
  await divider(page, "检查器宽度").press("Shift+ArrowLeft");
  const resized = await divider(page, "检查器宽度").getAttribute("aria-valuenow");
  await page.setViewportSize({ width: 390, height: 844 });
  const left = button(page, "分镜列表");
  const right = button(page, "检查器");
  await expect(right).toHaveAttribute("aria-pressed", "false");
  await left.click();
  await expect(page.getByRole("dialog", { name: "分镜列表" })).toBeVisible();
  await expect(button(page, "收起分镜列表")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(left).toBeFocused();
  await right.click();
  await expect(page.getByRole("dialog", { name: "检查器" })).toBeVisible();
  await page.keyboard.press("Control+f");
  await expect(page.getByLabel("查找分镜")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await button(page, "收起分镜列表").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(divider(page, "检查器宽度")).toHaveAttribute("aria-valuenow", resized!);
  await expect(page.locator("[inert]")).toHaveCount(0);
});

test("320 至 1920 像素窗口的工具栏按钮和标题均不相交，菜单支持方向键", async ({ page }) => {
  await load(page);
  for (const width of [320, 375, 390, 600, 601, 719, 720, 798, 799, 979, 980, 981, 1100, 1440, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    const safe = await page.locator("header").evaluate((header) => {
      const left = header.querySelector(".doc-left")!;
      const right = header.querySelector(".doc-right")!;
      const middle = header.querySelector(".doc-title")!.getBoundingClientRect();
      const rightEdge = Math.max(...Array.from(left.children, (c) => c.getBoundingClientRect().right));
      const leftEdge = Math.min(
        ...Array.from(right.children)
          .filter((c) => c.clientWidth)
          .map((c) => c.getBoundingClientRect().left),
      );
      return rightEdge <= middle.left && leftEdge >= middle.right && header.scrollWidth <= innerWidth;
    });
    expect(safe, "toolbar " + width).toBe(true);
  }
  await button(page, "其他导出格式").click();
  const menu = page.getByRole("menu", { name: "导出格式" });
  await expect(menu.getByRole("menuitem", { name: "导出 WebM" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "字幕 SRT" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "其他导出格式")).toBeFocused();
});
