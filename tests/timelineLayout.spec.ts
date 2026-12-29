import { test, expect } from "@playwright/test";

test("空轨收起保留添加入口，短镜头有图像，标尺与播放头分开", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 610 });
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  const area = page.getByRole("region", { name: "粗剪时间线" });
  await expect(area.locator(".vtl-voice")).toBeHidden();
  await expect(area.locator(".vtl-subtitle")).toBeHidden();
  await expect(area.locator(".vtl-music")).toBeVisible();
  for (const name of ["添加配音", "添加配乐", "字幕校对"]) {
    await expect(area.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
  }
  const third = area.locator(".vtl-clip").nth(2);
  await expect(third.locator("img").first()).toBeVisible();
  await page.keyboard.press("i");
  await page.keyboard.press("o");
  for (const width of [320, 361, 390, 590, 591, 761, 925, 926, 1121, 1440, 1920]) {
    await page.setViewportSize({ width, height: 720 });
    await expect
      .poll(() =>
        area.evaluate((el) => {
          const toolbar = el.querySelector(".vtl-tools")!;
          const body = el.querySelector(".vtl-scroll")!;
          const boxes = [...toolbar.querySelectorAll("button,input")]
            .map((e) => e.getBoundingClientRect())
            .filter((r) => r.width > 0);
          const hits = boxes.filter((a, i) =>
            boxes.some(
              (b, j) =>
                i !== j &&
                a.right > b.left + 0.01 &&
                b.right > a.left + 0.01 &&
                a.top < b.bottom - 0.01 &&
                b.top < a.bottom - 0.01,
            ),
          );
          return [
            toolbar.scrollWidth - toolbar.clientWidth,
            body.scrollHeight - body.clientHeight,
            hits.length,
            boxes.some((b) => b.left < 0 || b.right > window.innerWidth),
          ];
        }),
      )
      .toEqual([0, 0, 0, false]);
  }
  const label = (await area.locator(".vtl-time").first().boundingBox())!;
  const playhead = (await area.locator(".vtl-playhead").boundingBox())!;
  expect(playhead.y).toBeGreaterThanOrEqual(label.y + label.height - 2);
  await page.evaluate(async () => {
    // @ts-expect-error Resolved by Vite in browser context.
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    s.attachAssetsToShot(s.selectedShotId, "voice", [
      s.project.assets.find((a: { kind: string }) => a.kind === "audio"),
    ]);
  });
  await expect(area.locator(".vtl-voice")).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(area.locator(".vtl-voice")).toBeHidden();
});
