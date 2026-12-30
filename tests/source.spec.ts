import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { sourceGrid, validTrim } from "../src/lib/source";
import { blankProject, useWorkbenchStore } from "../src/store/useWorkbenchStore";

test("非整数项目帧率的源片出点包含当前帧，片尾保持精确素材时长", () => {
  const grid = sourceGrid(3000000, "30000/1001");
  expect(grid.count).toBe(90);
  expect(grid.at(30)).toBe(1001000);
  expect(grid.at(grid.frameAt(2999000) + 1)).toBe(3000000);
  expect(grid.endFrame(3000000)).toBe(grid.at(89));
  expect(validTrim(0, 99999, 3000000)).toBe(false);
  expect(validTrim(500000, 600000, 3000000)).toBe(true);
  expect(validTrim(1000000, 3000001, 3000000)).toBe(false);
});

test("候选裁剪、选用与撤销原子完成，过期来源不能覆盖新工程", () => {
  const get = useWorkbenchStore.getState;
  get().loadProject(blankProject(), null);
  const shotId = get().selectedShotId!;
  get().attachAssetsToShot(
    shotId,
    "picture",
    ["one", "two"].map((id) => ({
      id,
      source_path: id,
      file_name: id,
      kind: "video",
      duration_us: 3000000,
      width: 160,
      height: 90,
      has_audio: false,
      thumbnail_path: null,
    })),
  );
  const shot = () => get().project.episodes[0].scenes[0].shots[0];
  const first = shot().picture_takes[0],
    current = shot().active_picture_id;
  const trim = {
    project: get().project,
    slot: "picture" as const,
    shotId,
    takeId: first.id,
    trim_in_us: 200000,
    trim_out_us: 2200000,
    choose: true,
  };
  const count = get().undoStack.length;
  get().applySourceTrim({ ...trim, trim_in_us: 2150000 });
  expect(get().undoStack).toHaveLength(count);
  get().applySourceTrim(trim);
  expect(get().undoStack).toHaveLength(count + 1);
  expect(shot().active_picture_id).toBe(first.id);
  expect(shot().picture_takes[0]).toMatchObject({ trim_in_us: 200000, trim_out_us: 2200000 });
  get().applySourceTrim({ ...trim, trim_in_us: 500000 });
  expect(get().undoStack).toHaveLength(count + 1);
  expect(shot().picture_takes[0].trim_in_us).toBe(200000);
  get().undo();
  expect(shot().active_picture_id).toBe(current);
  expect(shot().picture_takes[0]).toEqual(first);
});

async function open(page: Page, voice = false) {
  const mime = voice ? "audio/wav" : "video/webm";
  const bytes = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    voice ? "sine=f=440:d=3:r=16000" : "testsrc2=s=160x90:d=3:r=25",
    "-f",
    voice ? "wav" : "webm",
    "pipe:1",
  ]).toString("base64");
  await page.goto("/");
  await expect(page.locator("header")).toBeVisible();
  await page.evaluate(
    async ({ bytes, mime, voice }) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const state = store.getState();
      const id = state.selectedShotId!;
      const url = URL.createObjectURL(
        new Blob([Uint8Array.from(atob(bytes), (s) => s.charCodeAt(0))], { type: mime }),
      );
      const slot = voice ? "voice" : "picture";
      state.attachAssetsToShot(
        id,
        slot,
        ["one", "two"].map((key) => ({
          id: key,
          source_path: url,
          file_name: key,
          kind: voice ? "audio" : "video",
          duration_us: 3000000,
          width: 160,
          height: 90,
          has_audio: voice,
          thumbnail_path: null,
        })),
      );
      const shot = store.getState().project.episodes[0].scenes[0].shots[0];
      const take = (voice ? shot.voice_takes : shot.picture_takes)[0];
      state.updateTake(id, slot, take.id, { volume: 0.35, note: "保持眼神连续", muted: voice });
      state.setPlayheadUs(680000);
      state.toggleContextLoop();
    },
    { bytes, mime, voice },
  );
  if (voice) await page.getByRole("button", { name: /配音 \(2\)/ }).click();
  return {
    button: page.getByRole("button", { name: "打开 v1 源监视器" }),
    dialog: page.getByRole("dialog", { name: "源监视器" }),
  };
}

async function readProgram(page: Page) {
  return page.evaluate(async () => {
    const s = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    const shot = s.project.episodes[0].scenes[0].shots[0];
    return {
      history: s.undoStack.length,
      time: s.playheadUs,
      marks: s.marks,
      active: shot.active_picture_id ?? shot.active_voice_id,
      first: shot.picture_takes[0] ?? shot.voice_takes[0],
    };
  });
}

test("候选源片的标记独立于节目，单独应用、撤销和选用各一步", async ({ page }) => {
  const { button, dialog } = await open(page);
  const before = await readProgram(page);
  await button.click();
  await expect(dialog).toContainText("保持眼神连续");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("i");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("o");
  await expect(dialog.getByTitle("跳到入点")).toHaveText("00:00.400");
  await expect(dialog.getByTitle("跳到出点前一帧")).toHaveText("00:00.840");
  expect(await readProgram(page)).toEqual(before);
  await dialog.getByRole("button", { name: "应用裁剪" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await readProgram(page)).toMatchObject({
    history: before.history + 1,
    active: before.active,
    time: before.time,
    first: { trim_in_us: 400000, trim_out_us: 840000, note: "保持眼神连续" },
  });
  await page.keyboard.press("Control+z");
  expect(await readProgram(page)).toEqual(before);
  await button.click();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("i");
  await dialog.getByRole("button", { name: "裁剪并选用" }).click();
  expect(await readProgram(page)).toMatchObject({
    active: before.first.id,
    history: before.history + 1,
    first: { trim_in_us: 400000 },
  });
  await page.keyboard.press("Control+z");
  expect(await readProgram(page)).toEqual(before);
});

test("配音试听沿用单段静音和音量，试听开关及取消不改工程", async ({ page }) => {
  const { button, dialog } = await open(page, true);
  const before = await readProgram(page);
  await button.click();
  const audio = dialog.locator("audio");
  // WebKit exposes the media element gain with float32 precision. The
  // project itself must still retain the exact original value.
  expect(before.first.volume).toBe(0.35);
  await expect
    .poll(() => audio.evaluate((el) => [el.muted, el.volume]))
    .toEqual([true, expect.closeTo(0.35, 6)]);
  await dialog.getByRole("button", { name: "仅试听静音" }).click();
  await dialog.getByRole("button", { name: "播放源片" }).click();
  await expect
    .poll(() => audio.evaluate((el) => !el.muted && !el.paused && el.currentTime > 0))
    .toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await readProgram(page)).toEqual(before);
});

test("快速掠览只创建一个静音解码器，离开缩略图立即释放", async ({ page }) => {
  await open(page);
  const before = await readProgram(page);
  const cards = page.locator("[data-source-skim]");
  await expect(cards).toHaveCount(2);
  const allocations = await page.evaluateHandle(() => {
    const created: HTMLVideoElement[] = [];
    const create = document.createElement.bind(document);
    document.createElement = ((...args: Parameters<typeof create>) => {
      const node = create(...args);
      if (node instanceof HTMLVideoElement) created.push(node);
      return node;
    }) as typeof create;
    return created;
  });
  await cards.first().hover();
  await expect(cards.first().locator("canvas")).toHaveCount(1);
  await cards.last().hover();
  await expect(cards.last().locator("canvas")).toHaveCount(1);
  await expect(cards.locator("canvas")).toHaveCount(1);
  expect(
    await allocations.evaluate((videos) =>
      videos.filter((v) => v.hasAttribute("src")).map((v) => v.muted),
    ),
  ).toEqual([true]);
  await page.mouse.move(0, 0);
  await expect(cards.locator("canvas")).toHaveCount(0);
  expect(
    await allocations.evaluate((videos) => videos.every((v) => !v.hasAttribute("src") && v.paused)),
  ).toBe(true);
  expect(await readProgram(page)).toEqual(before);
});
