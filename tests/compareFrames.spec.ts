import { expect, test, type Locator } from "@playwright/test";

function aligned(videos: Locator, offset: number) {
  return videos.evaluateAll(
    (els: HTMLVideoElement[], offset: number) =>
      els.length === 2 &&
      els.every((el, i) => {
        const expected = ((i ? 240000 : 120000) + offset) / 1e6;
        return (
          el.readyState >= 2 && !el.seeking && el.paused && Math.abs(el.currentTime - expected) < 0.002
        );
      }),
    offset,
  );
}

test("版本对照按共同区间的帧数落到末帧，取整后的出点仍是排他边界", async ({ page }) => {
  await page.goto("/?example=last-train");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const dialog = page.getByRole("dialog", { name: "版本对照" });
  const scrubber = dialog.getByLabel("对照帧");
  const videos = dialog.locator("video");
  for (const [fps, duration, last, offset] of [
    // Integer microseconds round up for both of these exclusive boundaries.
    ["24", 416667, 9, 375000],
    ["29.97", 133467, 3, 100100],
    // Partial frames round like the source monitor, including the half-frame tie.
    ["25", 455000, 10, 400000],
    ["25", 460000, 11, 440000],
    // An alternate take can be shorter than a frame after a split.
    ["25", 10000, 0, 0],
  ] as const) {
    await page.evaluate(
      async ({ fps, duration }) => {
        const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
        const project = structuredClone(store.getState().project);
        project.settings.fps = fps;
        const [current, other] = project.episodes[0].scenes[0].shots[0].picture_takes;
        current.trim_in_us = 120000;
        other.trim_in_us = 240000;
        other.trim_out_us = other.trim_in_us + duration;
        store.getState().loadProject(project, null);
      },
      { fps, duration },
    );
    await page.getByTitle("与当前版本对照 近景 · 等候").click();
    await expect(scrubber).toBeFocused();
    await expect.poll(() => aligned(videos, 0)).toBe(true);
    await scrubber.press("End");
    await expect(scrubber).toHaveAttribute("max", String(last));
    await expect(scrubber).toHaveValue(String(last));
    await expect.poll(() => aligned(videos, offset)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});
