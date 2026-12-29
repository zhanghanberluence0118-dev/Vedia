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
