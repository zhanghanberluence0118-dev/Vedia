import { test, expect } from "@playwright/test";
import { openEpisode } from "./episode";

const modulePath = "**/src/components/TakeDialog.tsx*";

test("对话框分包载入失败可关闭或重试，重试保留请求打开的版本", async ({ page }) => {
  await openEpisode(page);
  let requests = 0;
  await page.route(modulePath, (route) => (++requests < 3 ? route.abort() : route.continue()));
  const button = page.getByLabel("打开 v1 源监视器");
  const error = page.getByRole("dialog", { name: "打开失败" });
  await button.click();
  await expect(error).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await button.click();
  await expect(error).toBeVisible();
  await error.getByRole("button", { name: "重试" }).click();
  const viewer = page.getByRole("dialog", { name: "源监视器" });
  await expect(viewer).toContainText("候选 · v1");
  expect(requests).toBe(3);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
});

test("载入中取消不会迟到弹窗或误改当前版本，重新打开仍可使用", async ({ page }) => {
  await openEpisode(page);
  let resume!: () => void;
  const waiting = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route(modulePath, async (route) => {
    await waiting;
    await route.continue();
  });
  const compare = page.getByTitle("与当前版本对照 v1");
  await compare.click();
  const pending = page.getByRole("dialog", { name: "正在打开" });
  await expect(pending).toBeVisible();
  await page.keyboard.press("1");
  await pending.getByRole("button", { name: "取消" }).click();
  await expect(compare).toBeFocused();
  const response = page.waitForResponse(modulePath);
  resume();
  await response;
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^当前 v2 ·/ }).first()).toBeVisible();
  await compare.click();
  await expect(page.getByRole("dialog", { name: "版本对照" })).toBeVisible();
});
