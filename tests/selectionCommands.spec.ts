import { test, expect } from "@playwright/test";
import { openEpisode, openThreeShots } from "./episode";

test("批量删除确认显示受影响的版本，取消保留现场，撤销回到选区", async ({ page }) => {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const ids = assembleEpisode(s.project)
      .slice(0, 2)
      .map((row) => row.shot_id);
    s.setSelectedShots(ids, ids[1]);
    s.setIsPlaying(true);
  });
  const cards = page.locator("aside:first-child [data-shot-drop]");
  const confirm = page.getByRole("dialog", { name: "删除镜头" });
  await page.keyboard.press("Delete");
  await expect(confirm).toContainText("删除2 个镜头");
  await expect(confirm).toContainText("5 个画面或配音版本");
  await expect(confirm.getByText("取消")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(3);
  await expect(confirm).toHaveCount(0);
  await page.keyboard.press("Backspace");
  await confirm.getByText("确认删除").click();
  await expect(cards).toHaveCount(1);
  await page.getByRole("status").getByRole("button", { name: "撤销" }).click();
  await expect(cards).toHaveCount(3);
  expect(
    await page.evaluate(
      async () =>
        (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState().selectedShotIds
          .length,
    ),
  ).toBe(2);
});

test("删除与复制不劫持文本输入，单镜头直接删除可撤销，过期提示不会回退其他编辑", async ({ page }) => {
  await openThreeShots(page);
  const title = page.getByLabel("工程名称", { exact: true });
  await title.fill("旅程");
  await title.press("Backspace");
  await expect(title).toHaveValue("旅");
  await title.blur();
  const cards = page.locator("aside:first-child [data-shot-drop]");
  await expect(cards).toHaveCount(3);
  await page.keyboard.press("Control+d");
  await expect(cards).toHaveCount(4);
  await page.keyboard.press("Delete");
  await expect(cards).toHaveCount(3);
  const undo = page.getByRole("status").getByRole("button", { name: "撤销" });
  await expect(undo).toBeVisible();
  await title.fill("旅途");
  await expect(undo).toHaveCount(0);
  await expect(cards).toHaveCount(3);
});

test("确认删除时拒绝操作已切换的工程", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("Delete");
  const confirm = page.getByRole("dialog", { name: "删除镜头" });
  await expect(confirm).toBeVisible();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().updateProjectMeta({ name: "在另一个流程改动" });
  });
  await confirm.getByText("确认删除").click();
  await expect(page.getByText("工程已变化，请重新选择要删除的镜头。")).toBeVisible();
  await expect(page.locator("aside:first-child [data-shot-drop]")).toHaveCount(3);
});
