import { expect, test, type Page } from "@playwright/test";
import { defaultLayout, readLayout, readStudioMode } from "../src/lib/layout";

const mode = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const reel = (page: Page) => page.getByRole("navigation", { name: "选片镜头条" });
const toggle = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function load(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const video = page.getByLabel("节目监视器").locator("video");
  await expect.poll(() => video.evaluate((el) => el.readyState)).toBeGreaterThanOrEqual(2);
  return video;
}
async function state(page: Page) {
  return page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const s = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    return {
      us: s.playheadUs,
      primary: s.selectedShotId,
      group: s.selectedShotIds,
      edits: s.undoStack.length,
      playing: s.isPlaying,
    };
  });
}

test("旧偏好与非法输入不会改变选片和审片的推荐布局", () => {
  expect(readStudioMode(null)).toBe("cut");
  expect(readStudioMode("toString")).toBe("cut");
  expect(readLayout("null", "select")).toEqual(defaultLayout("select"));
  expect(readLayout("invalid", "review")).toEqual(defaultLayout("review"));
  expect(readLayout('{"sidebar":{"hidden":false}}', "review")).toEqual({
    sidebar: { hidden: false },
    inspector: { hidden: true },
    timeline: {},
  });
});

test("三个工作区独立记住面板和尺寸，不标脏工程，重置只作用于当前工作区", async ({ page }) => {
  await load(page);
  const inspector = page.getByRole("separator", { name: "检查器宽度" });
  await toggle(page, "分镜列表").click();
  await mode(page, "选片").click();
  await expect(reel(page)).toBeVisible();
  await expect(page.locator("#workspace-timeline")).toBeHidden();
  await inspector.press("ArrowLeft");
  const size = await inspector.getAttribute("aria-valuenow");
  await toggle(page, "展开完整时间线").click();
  await expect(reel(page)).toBeHidden();
  await expect(page.locator("#workspace-timeline")).toBeVisible();
  await mode(page, "审片").click();
  await expect(inspector).toBeHidden();
  await mode(page, "选片").click();
  await expect(inspector).toHaveAttribute("aria-valuenow", size!);
  await page.reload();
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  await expect(mode(page, "选片")).toBeEnabled();
  await expect(mode(page, "选片")).toBeChecked();
  await expect(inspector).toHaveAttribute("aria-valuenow", size!);
  await expect(reel(page)).toBeHidden();
  await page.keyboard.press("Control+Alt+0");
  await expect(reel(page)).toBeVisible();
  await page.keyboard.press("Shift+Digit1");
  await expect(mode(page, "剪辑")).toBeChecked();
  await expect(toggle(page, "分镜列表")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
  expect((await state(page)).edits).toBe(0);
});

test("切换工作区不换解码器，保持帧、播放状态、历史和多选", async ({ page }) => {
  const video = await load(page);
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const s = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    s.setSelectedShots(["s0", "s1"], "s0", "s1");
    s.setPlayheadUs(440000);
  });
  const before = await state(page);
  const decoder = await video.elementHandle();
  for (const title of ["选片", "审片", "剪辑"]) {
    await mode(page, title).click();
    expect(await state(page)).toEqual(before);
    expect(await video.evaluate((el, same) => el === same, decoder)).toBe(true);
  }
  await page.keyboard.press("Space");
  await expect.poll(async () => (await state(page)).us).toBeGreaterThan(before.us);
  await mode(page, "审片").click();
  expect((await state(page)).playing).toBe(true);
  expect(await video.evaluate((el, same) => el === same, decoder)).toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(async () => (await state(page)).playing).toBe(false);
});

test("键盘分区明确，镜头条选择、扩展、跳至首尾与审片邻镜同步", async ({ page }) => {
  await load(page);
  await mode(page, "剪辑").press("ArrowRight");
  await expect(mode(page, "选片")).toBeChecked();
  await expect(mode(page, "选片")).toBeFocused();
  await page.keyboard.press("Space");
  expect((await state(page)).playing).toBe(false);
  const active = reel(page).locator('[aria-current="true"]');
  await active.press("ArrowRight");
  await expect(active).toHaveAccessibleName(/^02 /);
  await expect(active).toBeFocused();
  await active.press("Shift+ArrowRight");
  expect((await state(page)).group).toEqual(["s1", "s2"]);
  await active.press("End");
  await expect(active).toHaveAccessibleName(/^04 /);
  await active.press("Home");
  await expect(active).toHaveAccessibleName(/^01 /);
  await page.keyboard.press("Shift+Digit3");
  await expect(mode(page, "审片")).toBeChecked();
  await page.getByRole("button", { name: /^下一镜 · / }).click();
  expect(await state(page)).toMatchObject({ primary: "s1", us: 3520000 });
  await page.getByRole("button", { name: /^上一镜 · / }).click();
  expect(await state(page)).toMatchObject({ primary: "s0", us: 0, edits: 0 });
  await page.getByLabel("工程名称").focus();
  await page.keyboard.press("Shift+Digit1");
  await expect(mode(page, "审片")).toBeChecked();
});

test("无法访问本地存储时也能在本窗口保留布局", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Denied", "SecurityError");
      },
    });
  });
  await page.goto("/");
  await mode(page, "选片").click();
  await toggle(page, "展开完整时间线").click();
  await mode(page, "审片").click();
  await mode(page, "选片").click();
  await expect(reel(page)).toBeHidden();
  await expect(mode(page, "选片")).toBeChecked();
});

test("选片把当前画面放在首位，数字键、列表和撤销仍按原始版本顺序工作", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  await mode(page, "选片").click();
  const shelf = page.getByRole("region", { name: "画面版本" });
  const takes = shelf.getByRole("button", { name: /^(选用|当前) / });
  await expect(takes).toHaveCount(2);
  await expect(shelf).toHaveAttribute("data-feature", "true");
  const images = shelf.locator(".take-frame");
  await expect
    .poll(() =>
      images.evaluateAll((elements) => {
        const [a, b] = elements.map((el) => el.getBoundingClientRect());
        return a.width === b.width && a.height === b.height && a.width > 160;
      }),
    )
    .toBe(true);
  await page.setViewportSize({ width: 1100, height: 690 });
  await expect(shelf).toHaveAttribute("data-layout", "list");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(shelf).toHaveAttribute("data-layout", "grid");
  await expect(takes.first()).toHaveAccessibleName(/^当前 远景/);
  await page.keyboard.press("2");
  await expect(takes.first()).toHaveAccessibleName(/^当前 全景/);
  await page.keyboard.press("2");
  expect((await state(page)).edits).toBe(1);
  await page.getByTitle("切换为列表", { exact: true }).click();
  await expect(takes.first()).toHaveAccessibleName(/^选用 远景/);
  await expect(takes.last()).toHaveAccessibleName(/^当前 全景/);
  await page.keyboard.press("Control+z");
  await expect(takes.first()).toHaveAccessibleName(/^当前 远景/);
  expect((await state(page)).edits).toBe(0);
});
