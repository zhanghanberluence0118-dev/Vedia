import { test, expect, type Locator, type Page } from "@playwright/test";
import { marker } from "./stillFixtures";

const card = (page: Page) => page.locator(".vtl-peek");
const field = (page: Page) => page.getByLabel("目标时间码");
const jump = (page: Page) => page.getByRole("dialog", { name: "跳转时间码" });
const clock = (page: Page) => page.getByRole("slider", { name: "时间标尺" });

async function setup(page: Page, raw: string, beyond = false) {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  await page.evaluate(
    async ({ raw, beyond }) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const { registerBrowserBlob } = await import("/src/lib/browserMedia.ts");
      const p = structuredClone(store.getState().project);
      p.name = "预览不落点";
      const ep = p.episodes[0];
      ep.bgm_clips = [];
      ep.cuts = [];
      const file = new File([Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))], "钟.mp4", {
        type: "video/mp4",
      });
      const asset = p.assets[0];
      p.assets = [asset];
      Object.assign(asset, {
        kind: "video",
        source_path: registerBrowserBlob(file),
        file_name: file.name,
        thumbnail_path: null,
        duration_us: beyond ? 4000000 : 2000000,
        width: 160,
        height: 90,
        has_audio: false,
      });
      const shots = ep.scenes[0].shots;
      shots.length = 2;
      for (const [i, s] of shots.entries()) {
        const take = s.picture_takes[0];
        s.active_picture_id = take.id;
        s.picture_takes = [take];
        Object.assign(take, {
          asset_id: asset.id,
          trim_in_us: i ? 1200000 : 240000,
          trim_out_us: i ? (beyond ? 4000000 : 2000000) : 1040000,
        });
      }
      store.getState().loadProject(p, null);
      (window as any).changes = [];
      store.subscribe((s, last) => {
        if (
          s.isPlaying !== last.isPlaying ||
          s.playheadUs !== last.playheadUs ||
          s.project !== last.project ||
          s.selectedShotId !== last.selectedShotId ||
          s.undoStack.length !== last.undoStack.length
        )
          (window as any).changes.push([s.playheadUs, s.selectedShotId]);
      });
    },
    { raw, beyond },
  );
  await expect(page.getByLabel("工程名称")).toHaveValue("预览不落点");
}

async function decoded(view: Locator, expected: number) {
  const v = view.locator('video[data-position-preview="ready"]');
  await expect(v).toHaveCount(1);
  // Read the actual picture, not just HTMLMediaElement.currentTime. Each
  // bar represents one bit of the source frame index before trimming.
  await expect
    .poll(() =>
      v.evaluate((el: HTMLVideoElement) => {
        if (el.seeking || !el.paused || !el.muted || el.readyState < 2) return -1;
        const canvas = document.createElement("canvas");
        canvas.width = 160;
        canvas.height = 90;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(el, 0, 0, 160, 90);
        let number = 0;
        for (let i = 0; i < 8; i++)
          if (ctx.getImageData(8 + 16 * i, 40, 1, 1).data[0] > 128) number += 1 << i;
        return number;
      }),
    )
    .toBe(expected);
}
const changes = (page: Page) => page.evaluate(() => (window as any).changes);

test("用 G 逐帧读原片的编号，越过共用原片的切点后从新入点起算，片尾看最后一帧", async ({
  page,
}, info) => {
  await setup(page, marker(info.outputPath("jump.mp4")));
  await page.keyboard.press("g");
  await decoded(jump(page), 6);
  await field(page).press("ArrowUp");
  await decoded(jump(page), 7);
  await field(page).press("Shift+ArrowUp");
  await decoded(jump(page), 17);
  await field(page).fill("0.760");
  await decoded(jump(page), 25);
  await field(page).press("ArrowUp");
  await decoded(jump(page), 30);
  const detached = await jump(page).locator("video").elementHandle();
  await jump(page).getByRole("button", { name: "片尾", exact: true }).click();
  await decoded(jump(page), 49);
  await field(page).press("Escape");
  await expect(page.locator("[data-position-preview]")).toHaveCount(0);
  expect(await detached!.evaluate((v) => v.hasAttribute("src"))).toBe(false);
  expect(await changes(page)).toEqual([]);
});

test("时间标尺停留后只启用一个静音预览，移动越过切点、快扫、离开与取消不触发布局和剪辑", async ({
  page,
}, info) => {
  await setup(page, marker(info.outputPath("ruler.mp4")));
  await page.keyboard.press("\\");
  const box = (await clock(page).boundingBox())!;
  const x = (t: number) => box.x + 12 + ((box.width - 36) * t) / 1.6;
  const visit = (t: number) => page.mouse.move(x(t), box.y + 5);
  await visit(0.16);
  await decoded(card(page), 10);
  await expect(card(page)).toContainText("00:00.160");
  const first = await card(page).locator("video").elementHandle();
  await visit(0.8);
  await expect(card(page)).toContainText("车窗倒影");
  await decoded(card(page), 30);
  expect(await first!.evaluate((v) => v.hasAttribute("src"))).toBe(false);
  for (let i = 0; i < 16; i++) await visit(0.86 + 0.04 * i);
  await visit(1.52);
  await decoded(card(page), 48);
  const second = await card(page).locator("video").elementHandle();
  await page.mouse.move(0, 0);
  await expect(card(page)).toHaveCount(0);
  expect(await second!.evaluate((v) => v.hasAttribute("src"))).toBe(false);
  expect(await changes(page)).toEqual([]);
  await visit(0.8);
  await decoded(card(page), 30);
  await page.mouse.down();
  await expect(card(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(clock(page)).toHaveAttribute("aria-valuetext", "00:00.000");
});

test("停留预览避开播放与减弱动态效果，窄窗口保持在屏内，按 G 能直接接手", async ({ page }) => {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  const hover = async (right = false) => {
    const rect = (await clock(page).boundingBox())!;
    await page.mouse.move(right ? rect.x + rect.width - 12 : rect.x + 15, rect.y + 5);
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await hover();
  await expect(page.locator(".vtl-hover-time")).toBeVisible();
  await page.waitForTimeout(350);
  await expect(card(page)).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("Space");
  await hover(true);
  await page.waitForTimeout(325);
  await expect(card(page)).toHaveCount(0);
  await page.keyboard.press("Space");
  await page.setViewportSize({ width: 340, height: 700 });
  await hover();
  await expect(card(page).locator("img")).toBeVisible();
  expect((await card(page).boundingBox())!.x).toBeGreaterThanOrEqual(0);
  await hover(true);
  await expect(card(page)).toContainText("海边车站");
  const box = (await card(page).boundingBox())!;
  expect(box.width + box.x).toBeLessThanOrEqual(340);
  await page.keyboard.press("g");
  await expect(card(page)).toHaveCount(0);
  await expect(jump(page).locator("img")).toBeVisible();
});

test("短片预览超出原件末尾不沿用旧画面，返回有效位置后能重新取帧", async ({ page }, info) => {
  await setup(page, marker(info.outputPath("short.mp4")), true);
  await page.keyboard.press("g");
  await field(page).fill("1");
  await decoded(jump(page), 35);
  await field(page).fill("2.88");
  await expect(jump(page).locator(".jump-still video")).toHaveCount(0);
  await expect(jump(page).locator(".jump-still svg")).toHaveCount(1);
  await field(page).fill("1.2");
  await decoded(jump(page), 40);
  await field(page).fill("5");
  await expect(jump(page).getByRole("alert")).toContainText("超出");
  await expect(page.locator("[data-position-preview]")).toHaveCount(0);
  expect(await changes(page)).toEqual([]);
});
