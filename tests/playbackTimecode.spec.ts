import { expect, test } from "@playwright/test";

test("连续 G 跳转、取消和 Esc 都及时释放时间码输入焦点", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByTitle("跳转时间码 (G)");
  const input = page.getByLabel("目标时间码");
  await expect(trigger).toBeVisible();
  // Rapidly reopen before WebKit's next layout. A hidden input that still
  // owns focus would consume the following G instead of opening the dialog.
  for (const query of ["1.4", "-5f", "0.4", "+4f", "0"]) {
    await page.keyboard.press("g");
    await input.fill(query);
    await page.keyboard.press("Enter");
  }
  await expect(trigger).toContainText("00:00.000");
  await page.keyboard.press("g");
  await input.fill("2");
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await expect(input).toHaveValue("00:00.000");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(input).toBeHidden();

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
