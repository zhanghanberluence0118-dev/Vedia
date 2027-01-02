import { expect, test } from "@playwright/test";

test("成片质检可从导出旁打开，定位镜头且不阻止继续导出", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toBeVisible();
  const badge = page.getByRole("button", { name: /成片质检/ });
  await expect(badge).toBeVisible();
  await badge.click();
  const dialog = page.getByRole("dialog", { name: "成片质检" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/黑场|留黑|没有画面/)).toBeVisible();
  await dialog.getByRole("button", { name: "定位" }).first().click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "导出 WebM 或 MP4" }).click();
  await expect(page.getByRole("dialog", { name: "出片检查" })).toBeVisible();
});

test("剧集模板、批量镜号和素材来源入口保持本地且可预览", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("搜索命令、台词、#镜号或时间码").fill("剧集模板");
  await page.keyboard.press("Enter");
  const templates = page.getByRole("dialog", { name: "剧集模板" });
  await expect(templates).toBeVisible();
  await templates.getByLabel("模板名称").fill("夜戏竖屏");
  await templates.getByRole("button", { name: "保存为本地模板" }).click();
  await expect(templates.getByText("夜戏竖屏")).toBeVisible();
  await templates.getByRole("button", { name: "关闭剧集模板" }).click();

  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("搜索命令、台词、#镜号或时间码").fill("批量整理镜号");
  await page.keyboard.press("Enter");
  const rename = page.getByRole("dialog", { name: "批量整理镜号" });
  await expect(rename.getByRole("table", { name: "镜号预览" })).toContainText("S01-01");
  await rename.getByRole("button", { name: /应用/ }).click();
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        // @ts-expect-error Browser-resolved Vite module.
        const store = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore;
        return store.getState().project.episodes[0].scenes[0].shots[0].title;
      }),
    )
    .toBe("S01-01");
  await page.keyboard.press("Control+z");
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        // @ts-expect-error Browser-resolved Vite module.
        const store = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore;
        return store.getState().project.episodes[0].scenes[0].shots[0].title;
      }),
    )
    .toBe("镜头 1");

  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("搜索命令、台词、#镜号或时间码").fill("素材来源");
  await page.keyboard.press("Enter");
  const sources = page.getByRole("dialog", { name: "素材来源" });
  await expect(sources.getByText("预留扩展接口，当前仅使用本地素材导入").first()).toBeVisible();
  await expect(sources.getByText("当前使用")).toBeVisible();
  await expect(sources.getByText("Sora")).toBeVisible();
});
