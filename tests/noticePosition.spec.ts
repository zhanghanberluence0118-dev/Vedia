import { expect, test, type Page } from "@playwright/test";

async function insert(page: Page, button: string, sample: number) {
  const [file] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: button, exact: true }).click({ timeout: 2500 }),
  ]);
  await file.setFiles("public/samples/late-tide/media/still" + sample + ".png");
  await expect
    .poll(() =>
      page.evaluate(async () => {
        // @ts-expect-error Browser-resolved module
        const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
        return useWorkbenchStore.getState().project.assets.length;
      }),
    )
    .toBe(sample);
}
async function notify(page: Page) {
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved module
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().showToast("error", "本机恢复草稿不可用，请及时手动保存。");
  });
  await expect(page.getByRole("alert")).toBeVisible();
}
const picker = "导入视频或图片";

test("提示出现时仍能连续选择本地画面，任意宽度的通知都不盖住版本工具栏", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await insert(page, "导入画面", 1);
  await notify(page);
  await insert(page, picker, 2);
  await expect(page.getByText(/已添加 1 个画面版本/)).toBeVisible();
  await insert(page, picker, 3);
  for (const width of [720, 980, 1060, 1120, 1440]) {
    await page.setViewportSize({ width, height: 680 });
    await notify(page);
    const notice = page.locator(".vd-notice");
    const panel = page.locator("[data-panel=inspector]");
    await expect
      .poll(async () => {
        const a = await notice.boundingBox(),
          b = await panel.boundingBox();
        return !!a && !!b && a.x >= 0 && a.x + a.width <= b.x;
      })
      .toBe(true);
    await page.getByRole("button", { name: picker, exact: true }).click({ trial: true, timeout: 1600 });
  }
  await page.getByRole("button", { name: "关闭通知" }).click();
  await expect(page.locator(".vd-notice")).toHaveCount(0);
});

test("小窗通知跟随抽屉，不遮挡导入按钮，关闭通知后输入焦点仍归抽屉", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  const trigger = page.getByRole("button", { name: "检查器", exact: true });
  await trigger.click();
  const drawer = page.getByRole("dialog", { name: "检查器" });
  await notify(page);
  await expect(drawer.getByRole("alert")).toBeVisible();
  await drawer.getByRole("button", { name: picker, exact: true }).click({ trial: true, timeout: 1600 });
  await drawer.getByRole("button", { name: "关闭通知" }).click();
  await page.keyboard.press("Tab");
  expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
});
