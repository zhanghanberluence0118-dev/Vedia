import { expect, test } from "@playwright/test";

test("工程主页显示实际样片封面，在窄窗内完整操作并将焦点还给入口", async ({ page }) => {
  await page.goto("/?example=late-tide");
  const name = page.getByLabel("工程名称");
  await expect(name).toHaveValue("晚潮");
  const open = page.getByRole("button", { name: "工程管理", exact: true });
  await open.focus();
  await open.press("Enter");
  const home = page.getByRole("dialog", { name: "工程管理" });
  await expect(home).toBeVisible();
  await expect(home.getByRole("button", { name: "按镜头目录导入" })).toHaveCount(0);
  await expect(home.getByRole("button", { name: "整理便携工程" })).toHaveCount(0);
  await expect(home.getByRole("heading", { name: "晚潮" })).toBeVisible();
  await expect(home.getByText(/10 项素材.*16:9.*25 fps/)).toBeVisible();
  for (const sample of ["晚潮", "末班车"]) {
    const cover = home.getByRole("button", { name: "试剪《" + sample + "》" }).locator("img");
    await expect
      .poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(100);
  }
  await page.keyboard.press("2");
  await page.keyboard.press("Escape");
  await expect(home).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.press("Enter");
  await page.setViewportSize({ width: 320, height: 510 });
  await expect(home).toBeVisible();
  expect(await home.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await home.getByRole("button", { name: "试剪《末班车》" }).click();
  await expect(name).toHaveValue("末班车");
  await expect(home).toHaveCount(0);
});

test("从主页打开浏览器工程包，选择器随主页关闭仍然有效", async ({ page }, info) => {
  page.on("filechooser", () => {});
  await page.goto("/?example=late-tide");
  const name = page.getByLabel("工程名称");
  const open = page.getByRole("button", { name: "工程管理", exact: true });
  const home = page.getByRole("dialog", { name: "工程管理" });
  await expect(name).toHaveValue("晚潮");
  await open.click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    home.getByRole("button", { name: "下载工程包" }).click(),
  ]);
  const saved = info.outputPath("tide.vedia.zip");
  await download.saveAs(saved);
  await open.click();
  await home.getByRole("button", { name: "新建空白工程" }).click();
  await expect(name).not.toHaveValue("晚潮");
  await open.click();
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    home.getByRole("button", { name: /^打开工程/ }).click(),
  ]);
  await expect(home).toHaveCount(0);
  await picker.setFiles(saved);
  await expect(name).toHaveValue("晚潮");
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
});
