import { expect, test } from "@playwright/test";
import { openEpisode } from "./episode";

test("应用或取消精修都会释放已卸载的两个视频，原件仍可再次预览", async ({ page }) => {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    const [first] = assembleEpisode(state.project);
    state.updateTake(first.shot_id, "picture", first.picture_take!.id, { trim_out_us: 2_000_000 });
  });
  const dialog = page.getByRole("dialog", { name: "双画面精修" });
  const previews = dialog.locator("video");
  for (const key of ["Escape", "Enter"]) {
    await page.keyboard.press("t");
    await expect
      .poll(() =>
        previews.evaluateAll((nodes: HTMLVideoElement[]) =>
          nodes.map((video) => video.src.startsWith("blob:") && video.readyState >= 2 && !video.error),
        ),
      )
      .toEqual([true, true]);
    // Keep references as a regression check: cleanup cannot rely on GC.
    const players = await previews.elementHandles();
    await dialog.getByRole("slider").press("ArrowRight");
    await page.keyboard.press(key);
    await expect(dialog).toHaveCount(0);
    for (const handle of players) {
      await expect
        .poll(() =>
          handle.evaluate(
            (video: HTMLVideoElement) =>
              !video.isConnected && !video.hasAttribute("src") && video.readyState === 0,
          ),
        )
        .toBe(true);
      await handle.dispose();
    }
  }
});

test("精修输入超限后点到别处仍阻止提交，全角数值和方向键可以修正", async ({ page }) => {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    const [first] = assembleEpisode(state.project);
    state.updateTake(first.shot_id, "picture", first.picture_take!.id, { trim_out_us: 2_000_000 });
  });
  await page.keyboard.press("t");
  const dialog = page.getByRole("dialog", { name: "双画面精修" });
  const entry = dialog.getByLabel("输入帧偏移");
  const apply = dialog.getByRole("button", { name: "应用精修" });
  await entry.fill("＋１２");
  await expect(dialog.getByRole("slider")).toHaveValue("12");
  await expect(apply).toBeEnabled();
  await entry.fill("１２６");
  await dialog.getByRole("heading").click();
  await expect(entry).toHaveValue("１２６");
  await expect(entry).toHaveAccessibleDescription(/请输入 .*25/);
  await expect(apply).toBeDisabled();
  await dialog.getByRole("slider").press("Enter");
  await expect(dialog).toBeVisible();
  await entry.fill("＋１５");
  await entry.press("Shift+ArrowDown");
  await expect(dialog.getByRole("slider")).toHaveValue("5");
  await entry.press("ArrowUp");
  await expect(entry).toHaveValue("+6");
  await entry.fill("−");
  await dialog.getByRole("button", { name: "复位" }).click();
  await expect(entry).toHaveValue("0");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await entry.fill("99");
  await dialog.getByRole("button", { name: "+1 帧", exact: true }).click();
  await expect(entry).toHaveValue("+1");
  await apply.click();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(async () => {
      const { assembleEpisode, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      return assembleEpisode(useWorkbenchStore.getState().project)[0].duration_us;
    }),
  ).toBe(2040000);
});
