import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";

async function openEpisode(page: Page) {
  const generate = (input: string, format: string) =>
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", input, "-f", format, "pipe:1"]).toString(
      "base64",
    );
  const video = generate("testsrc2=s=320x180:d=3:r=25", "webm");
  await page.goto("/");
  await expect(page.locator("header")).toBeVisible();
  await page.evaluate(async (video) => {
    const { useWorkbenchStore: store, assembleEpisode } = await import(
      "/src/store/useWorkbenchStore.ts"
    );
    const picture = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(video), (c) => c.charCodeAt(0))], { type: "video/webm" }),
    );
    const asset = (id: string) => ({
      id,
      file_name: id,
      kind: "video",
      duration_us: 3000000,
      source_path: picture,
      has_audio: false,
      thumbnail_path: null,
      width: 320,
      height: 180,
    });
    const state = store.getState();
    for (const [i, shot] of assembleEpisode(state.project).entries())
      state.attachAssetsToShot(shot.shot_id, "picture", [asset(i + ".webm")]);
  }, video);
  await expect(page.locator("video")).toHaveCount(1);
}

async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const { assembleEpisode, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    return {
      shots: assembleEpisode(state.project).map((shot) => ({
        id: shot.shot_id,
        start: shot.timeline_start_us,
        duration: shot.duration_us,
        speed: shot.speed,
        text: shot.dialogue_text,
        trimIn: shot.picture_take?.trim_in_us,
        trimOut: shot.picture_take?.trim_out_us,
      })),
      selected: state.selectedShotIds,
      playhead: state.playheadUs,
      undo: state.undoLabels,
      redo: state.redoLabels,
      total: assembleEpisode(state.project).reduce((sum, shot) => sum + shot.duration_us, 0),
    };
  });
}

test("刀片切分保持源区间和字幕，输入框不劫持 B", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("Shift+Period");
  await page.keyboard.press("b");
  let state = await snapshot(page);
  expect(state.shots).toHaveLength(4);
  expect(state.shots[0].duration).toBe(400000);
  expect(state.shots[1].duration).toBe(2600000);
  expect(state.shots[0].trimOut).toBe(400000);
  expect(state.shots[1].trimIn).toBe(400000);
  expect((state.shots[0].text + state.shots[1].text).replace(/\s/g, "")).toContain("今夜的雨");
  expect(state.undo.at(-1)).toBe("切分镜头");
  await page.getByLabel("工程名称").click();
  await page.keyboard.press("b");
  expect((await snapshot(page)).shots).toHaveLength(4);
  await page.keyboard.press("Escape");
  await page.getByTitle("在播放头切分镜头 (B)").click();
  expect((await snapshot(page)).shots.length).toBeGreaterThanOrEqual(4);
});

test("波纹删除多选镜头后后续镜头前移，并可整步撤销", async ({ page }) => {
  await openEpisode(page);
  const cards = page.locator("aside:first-child [data-shot-drop]");
  await cards.nth(0).click();
  await cards.nth(1).click({ modifiers: ["Shift"] });
  expect((await snapshot(page)).selected).toHaveLength(2);
  await page.keyboard.press("Shift+Delete");
  let state = await snapshot(page);
  expect(state.shots).toHaveLength(1);
  expect(state.shots[0].start).toBe(0);
  expect(state.total).toBe(3000000);
  expect(state.undo.at(-1)).toBe("批量删除");
  await page.keyboard.press("Control+z");
  state = await snapshot(page);
  expect(state.shots).toHaveLength(3);
  await page.keyboard.press("Control+Shift+z");
  expect((await snapshot(page)).shots).toHaveLength(1);
  await page.keyboard.press("Control+z");
  expect((await snapshot(page)).shots).toHaveLength(3);
  await page.keyboard.press("Control+y");
  expect((await snapshot(page)).shots).toHaveLength(1);
});

test("变速改变时间线时长，多选批量变速可一步撤销", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("Period");
  const beforeEnd = (await snapshot(page)).playhead;
  await page.getByLabel("镜头变速").fill("2");
  await page.getByLabel("镜头变速").focus();
  await page.keyboard.press("End");
  expect((await snapshot(page)).playhead).toBe(beforeEnd);
  let state = await snapshot(page);
  expect(state.shots[0].speed).toBe(2);
  expect(state.shots[0].duration).toBe(1500000);
  expect(state.total).toBe(7500000);
  await expect
    .poll(() => page.locator("video").evaluate((el) => el.playbackRate))
    .toBe(2);
  await page.locator("aside:first-child [data-shot-drop]").nth(0).click();
  await page.locator("aside:first-child [data-shot-drop]").nth(2).click({ modifiers: ["ControlOrMeta"] });
  await page.getByLabel("镜头变速").fill("0.5");
  state = await snapshot(page);
  expect(state.shots[0].speed).toBe(0.5);
  expect(state.shots[2].speed).toBe(0.5);
  expect(state.undo.at(-1)).toBe("批量变速");
  await page.locator("header").click();
  await page.keyboard.press("Control+z");
  state = await snapshot(page);
  expect(state.shots[0].speed).toBe(2);
  expect(state.shots[2].speed).toBe(1);
  await page.getByTitle("将选中镜头右移").click();
});

test("多步撤销重做显示最近操作名，重新加载清空历史", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("Shift+Period");
  await page.keyboard.press("b");
  await expect.poll(async () => (await snapshot(page)).shots.length).toBe(4);
  await page.getByLabel("镜头变速").fill("1.5");
  await expect(page.getByText("可撤销 调整变速")).toBeVisible();
  expect((await snapshot(page)).shots[1].speed).toBe(1.5);
  await page.getByTitle("撤销 (Cmd+Z)").click();
  await expect(page.getByText("可撤销 切分镜头")).toBeVisible();
  await page.getByTitle("重做 (Cmd+Shift+Z)").click();
  expect((await snapshot(page)).shots[1].speed).toBe(1.5);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    state.loadProject(state.project, null);
  });
  const state = await snapshot(page);
  expect(state.undo).toEqual([]);
  expect(state.redo).toEqual([]);
});
