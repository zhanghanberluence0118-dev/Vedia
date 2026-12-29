import { expect, test, type Page } from "@playwright/test";
import { scrubTime, videoPosition } from "../src/lib/monitor";
import { frameUs } from "../src/lib/time";
import type { AssembledShot } from "../src/types/vedia";

test("监视器遵循分数帧率，终点不解码裁掉的下一帧", () => {
  const duration = frameUs("30000/1001");
  expect(scrubTime(-0.1, 1001000, duration)).toBe(0);
  expect(scrubTime(0.5, 1001000, duration)).toBe(500500);
  expect(scrubTime(1.1, 1001000, duration)).toBe(1001000);
  const clip = {
    timeline_start_us: 1001000,
    duration_us: 1001000,
    picture_take: { trim_in_us: 730000 },
  } as AssembledShot;
  expect(videoPosition(clip, 0, duration)).toBe(0.73);
  expect(videoPosition(clip, 1001000, duration)).toBe(0.73);
  expect(videoPosition(clip, 2002000, duration)).toBe(1.697633);
  expect(videoPosition(clip, 3000000, duration)).toBe(1.697633);
});
async function demo(page: Page) {
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const video = page.getByLabel("节目监视器").locator("video");
  await expect.poll(() => video.evaluate((v) => v.readyState)).toBeGreaterThanOrEqual(2);
  return video;
}
function state(page: Page) {
  return page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const s = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    return {
      us: s.playheadUs,
      selected: s.selectedShotIds,
      id: s.selectedShotId,
      anchor: s.selectionAnchorId,
      playing: s.isPlaying,
      edits: s.undoStack.length,
    };
  });
}

test("拖动预览进度时可 Esc 撤回定位，保留多选、锚点和大屏状态", async ({ page }) => {
  await demo(page);
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const s = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState();
    s.setSelectedShots(["s0", "s1"], "s1", "s0");
    s.setPlayheadUs(3880000);
  });
  const before = await state(page);
  await page.keyboard.press("f");
  const scrub = page.getByRole("slider", { name: "预览播放位置" });
  const r = (await scrub.boundingBox())!;
  await page.mouse.move(r.x + r.width * 0.8, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.9, r.y + r.height / 2);
  expect((await state(page)).id).toBe("s3");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "退出大屏" })).toBeVisible();
  expect(await state(page)).toEqual(before);
  await scrub.press("Home");
  await scrub.press("ArrowRight");
  await scrub.press("Shift+ArrowRight");
  expect(await state(page)).toMatchObject({ us: 440000, id: "s0", playing: false, edits: 0 });
  await scrub.press("PageDown");
  expect(await state(page)).toMatchObject({ us: 3520000, id: "s1" });
  await scrub.press("End");
  expect(await state(page)).toMatchObject({ us: 15040000, id: "s3" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "大屏监视器" })).toBeVisible();
});

test("放大、移动和构图辅助只改变监视器，双击居中，键盘退出大屏还原焦点", async ({ page }) => {
  const video = await demo(page);
  const toggle = page.getByTitle("安全框", { exact: true });
  const options = page.getByRole("button", { name: "监视器视图" });
  const menu = (name: string) => page.getByRole("menuitem", { name });
  await toggle.click();
  await options.click();
  await menu("显示三分线").click();
  await options.click();
  await menu("放大至 2 倍").click();
  const frame = page.locator(".viewer-canvas");
  await expect(frame).toHaveAttribute("data-scale", "2");
  const box = (await frame.boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(16 / 9, 2);
  expect((await page.getByLabel("安全框").boundingBox())?.width).toBeCloseTo(box.width, 1);
  expect((await page.getByLabel("三分构图参考线").boundingBox())?.height).toBeCloseTo(box.height, 1);
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  const origin = (await video.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(x + 44, y + 25, { steps: 4 });
  await page.mouse.up();
  const moved = (await video.boundingBox())!;
  expect(moved.x - origin.x).toBeCloseTo(44, 0);
  expect(moved.y - origin.y).toBeCloseTo(25, 0);
  await frame.dblclick();
  await expect.poll(() => video.boundingBox()).toEqual(origin);
  const project = page.getByRole("button", { name: "工程管理" });
  await project.focus();
  await page.keyboard.press("f");
  await expect(page.locator("header")).toHaveAttribute("inert", "");
  await page.keyboard.press("g");
  await expect(page.getByLabel("目标时间码")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("目标时间码")).not.toBeVisible();
  await expect(page.getByRole("button", { name: "退出大屏" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(project).toBeFocused();
  expect(await state(page)).toMatchObject({ us: 0, edits: 0, playing: false });
});
