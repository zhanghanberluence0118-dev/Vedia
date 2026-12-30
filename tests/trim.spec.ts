import { test, expect, type Page } from "@playwright/test";
import { openEpisode } from "./episode";
async function setup(page: Page) {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const [first, second] = assembleEpisode(s.project);
    s.updateTake(first.shot_id, "picture", first.picture_take!.id, { trim_out_us: 2000000 });
    s.updateTake(second.shot_id, "picture", second.picture_take!.id, {
      trim_in_us: 400000,
      trim_out_us: 2400000,
    });
    s.selectShot(second.shot_id);
    s.setPlayheadUs(2000000);
  });
}
async function read(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const shots = assembleEpisode(s.project);
    return {
      cut: shots[1].timeline_start_us,
      next: shots[2].timeline_start_us,
      playhead: s.playheadUs,
      range: shots.slice(0, 2).map((v) => [v.picture_take?.trim_in_us, v.picture_take?.trim_out_us]),
      voice: shots[0].voice_take,
      music: s.project.episodes[0].bgm_clips,
      history: s.undoStack.length,
    };
  });
}
test("滚动修剪逐帧限位，画面时码及撤销重做", async ({ page }) => {
  await setup(page);
  const initial = await read(page);
  await page.keyboard.press("t");
  const d = page.getByRole("dialog", { name: "双画面精修" });
  await expect(d.getByRole("slider")).toHaveAttribute("min", "-10");
  await expect(d.getByRole("slider")).toHaveAttribute("max", "25");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(d).toContainText("切点 00:02.400");
  await expect
    .poll(() =>
      d
        .locator("video")
        .evaluateAll((els: HTMLVideoElement[]) => els.map((v) => Math.round(v.currentTime * 1000))),
    )
    .toEqual([2360, 800]);
  expect(await read(page)).toEqual(initial);
  await d.getByRole("button", { name: "应用精修" }).click();
  const after = {
    ...initial,
    cut: 2400000,
    playhead: 2400000,
    history: initial.history + 1,
    range: [
      [0, 2400000],
      [800000, 2400000],
    ],
  };
  expect(await read(page)).toEqual(after);
  await page.keyboard.press("Control+z");
  expect(await read(page)).toEqual(initial);
  await page.keyboard.press("Control+Shift+z");
  expect(await read(page)).toEqual(after);
});
test("滑移只改原片区间，取消和过期计划都不写入工程", async ({ page }) => {
  await setup(page);
  const initial = await read(page);
  const d = page.getByRole("dialog", { name: "双画面精修" });
  await page.getByRole("button", { name: "双画面精修" }).click();
  await d.getByRole("button", { name: "滑移画面" }).click();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await expect(d).not.toBeVisible();
  expect(await read(page)).toEqual(initial);
  await page.keyboard.press("t");
  await d.getByRole("button", { name: "滑移画面" }).click();
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(d.getByRole("button", { name: "-1 帧", exact: true })).toBeDisabled();
  await d.getByRole("button", { name: "应用精修" }).click();
  expect(await read(page)).toEqual({
    ...initial,
    range: [
      [0, 2000000],
      [0, 2000000],
    ],
    history: initial.history + 1,
  });
  await page.keyboard.press("t");
  await page.keyboard.press("ArrowRight");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().undo();
  });
  await expect(d.getByRole("button", { name: "应用精修" })).toBeDisabled();
  expect(await read(page)).toEqual(initial);
});
test("30fps 半帧处移动一帧须改变原生舍入后的帧号", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("t");
  await expect(page.getByRole("button", { name: "应用精修" })).toBeDisabled();
  await page.keyboard.press("Escape");
  const result = await page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } =
      await import("/src/store/useWorkbenchStore.ts");
    const { trimPlan } = await import("/src/lib/trim.ts");
    const project = structuredClone(store.getState().project);
    project.settings.fps = "30/1";
    const shots = assembleEpisode(project);
    shots[0].picture_take!.trim_out_us = shots[0].duration_us = shots[1].timeline_start_us = 250000;
    const plan = (frames: number) => trimPlan(shots, { project, time: 250000, mode: "roll", frames });
    return [plan(1).at, plan(-1).error];
  });
  expect(result).toEqual([283334, "已超出可用素材范围。"]);
});
