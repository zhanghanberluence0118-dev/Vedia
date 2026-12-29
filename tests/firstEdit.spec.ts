import { test, expect } from "@playwright/test";

test("新建和启动都是无台词的单空镜，设置、撤销与第一份素材相互连贯", async ({ page }) => {
  page.on("filechooser", () => {});
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/samples/")) requests.push(r.url());
  });
  await page.goto("/");
  const setup = page.getByRole("group", { name: "画幅预设" });
  const wide = setup.getByRole("button", { name: "横屏 16:9" });
  const aspect = page.getByLabel("画幅比例", { exact: true });
  const rate = page.getByLabel("帧率", { exact: true });
  const picker = page.getByLabel("时间线帧率", { exact: true });
  await expect(page.locator("aside:first-child [data-shot-drop]")).toHaveCount(1);
  await expect(page.locator(".viewer-captions")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打开示例《晚潮》" })).toBeVisible();
  await expect(page.getByRole("button", { name: "打开示例《末班车》" })).toBeVisible();
  await wide.click();
  await expect(aspect).toHaveValue("16:9");
  await expect(page.getByText("1920 × 1080", { exact: true })).toBeVisible();
  await picker.selectOption("30000/1001");
  await expect(rate).toHaveValue("30000/1001");
  await page.getByLabel("工程管理", { exact: true }).focus();
  await page.keyboard.press("Control+z");
  await expect(picker).toHaveValue("25/1");
  await aspect.selectOption("1:1");
  await expect(setup.getByRole("button", { name: "方形 1:1" })).toHaveAttribute("aria-pressed", "true");
  expect(requests).toEqual([]);
  const [files] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "导入画面", exact: true }).click(),
  ]);
  await files.setFiles("public/samples/late-tide/media/still1.png");
  await expect(page.locator(".viewer-content > img")).toBeVisible();
  await expect(setup).toHaveCount(0);
  await expect(page.locator(".viewer-starter")).toHaveCount(0);
  const frame = (await page.locator(".viewer-canvas").boundingBox())!;
  expect(frame.width / frame.height).toBeCloseTo(1, 2);
  await page.keyboard.press("Control+z");
  await expect(setup).toBeVisible();
  await expect(aspect).toHaveValue("1:1");
  await page.getByRole("button", { name: "工程管理" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "新建空白工程" }).click();
  await expect(aspect).toHaveValue("9:16");
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
  await expect(page.locator(".viewer-starter")).toBeVisible();
});

test("竖屏窄窗首屏可同时看到两个样片和分镜入口，拆图可返回工程管理", async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 690 });
  await page.goto("/");
  for (const name of [
    "打开示例《晚潮》",
    "打开示例《末班车》",
    "导入画面",
    "批量导分镜",
    "拆分分镜图",
  ]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 0.98 });
  }
  await page.getByRole("button", { name: "拆分分镜图", exact: true }).click();
  const board = page.getByRole("dialog", { name: "拆分分镜图" });
  await expect(board).toBeVisible();
  await board.getByRole("button", { name: "返回工程管理" }).click();
  await expect(page.getByRole("dialog", { name: "工程管理" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
