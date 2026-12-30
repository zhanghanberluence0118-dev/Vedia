import { readFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";

// Loading the entire packaged file into an empty page avoids a dev server,
// including accidental requests that relative Vite URLs could hide.
const html = await readFile(new URL("../dist-example/Vedia.html", import.meta.url), "utf8");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({
    offline: true,
    locale: "zh-CN",
    viewport: { width: 1280, height: 800 },
  });
  const requests = [],
    errors = [];
  page.on("request", (r) => {
    if (!/^(?:blob|data):/.test(r.url())) requests.push(r.url());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent(html);
  const icons = await page
    .locator("link[rel=icon],link[rel=apple-touch-icon]")
    .evaluateAll(async (links) => {
      return Promise.all(
        links.map(async (link) => {
          if (!link.href.startsWith("data:image/")) throw Error("应用图标未嵌入离线包。");
          const img = new Image();
          img.src = link.href;
          await img.decode();
          return [img.naturalWidth, img.naturalHeight];
        }),
      );
    });
  expect(icons).toEqual([
    [32, 32],
    [100, 100],
    [180, 180],
  ]);
  const start = html.includes('data-example="late-tide"') ? "晚潮" : "末班车";
  const name = page.getByLabel("工程名称");
  await expect(name).toHaveValue(start);
  const home = page.getByRole("button", { name: "工程管理" });
  const logo = home.locator("img");
  await expect.poll(() => logo.evaluate((i) => i.naturalWidth)).toBeGreaterThan(0);
  const monitor = page.getByLabel("节目监视器");
  async function openSample(title) {
    await home.click();
    await page.getByRole("button", { name: "试剪《" + title + "》" }).click();
    await expect(name).toHaveValue(title);
  }
  async function verify(title) {
    const video = title === "末班车";
    const image = monitor.locator(".viewer-canvas " + (video ? "video" : "img")).first();
    await expect(image).toHaveAttribute("src", /^blob:/);
    const source = await image.getAttribute("src");
    if (!video) {
      await expect.poll(() => image.evaluate((el) => el.naturalWidth)).toBe(836);
    } else if (await image.evaluate((el) => el.canPlayType('video/mp4; codecs="avc1.64001f"'))) {
      await expect.poll(() => image.evaluate((el) => el.videoWidth)).toBe(1280);
      await page.keyboard.press("Space");
      await expect.poll(() => image.evaluate((el) => el.currentTime)).toBeGreaterThan(0.2);
      await page.keyboard.press("k");
    }
    await page.keyboard.press("Home");
    await page.keyboard.press("2");
    await expect(image).not.toHaveAttribute("src", source);
    await page.keyboard.press("Control+z");
    await expect(image).toHaveAttribute("src", source);
    return source;
  }
  const original = await verify(start);
  const other = start === "末班车" ? "晚潮" : "末班车";
  await openSample(other);
  await verify(other);
  await openSample(start);
  expect(await verify(start)).toBe(original);

  if (start !== "晚潮") await openSample("晚潮");
  await page.getByRole("button", { name: "其他导出格式" }).click();
  await page.getByRole("menuitem", { name: "分镜图 PNG" }).click();
  const sheet = page.getByRole("dialog", { name: "导出分镜图" });
  await sheet.getByRole("button", { name: "纯画面" }).click();
  const grid = sheet.getByRole("img", { name: /分镜图预览/ });
  await expect(grid).toBeVisible({ timeout: 15000 });
  expect(
    await grid.evaluate(async (el) => {
      await el.decode();
      return [el.naturalWidth, el.naturalHeight];
    }),
  ).toEqual([2560, 1440]);
  await sheet.getByRole("button", { name: "返回剪辑" }).click();
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
  console.log(
    "离线示例《末班车》和《晚潮》启动、图标、切换、撤销、复用、分镜预览均正常。未请求外部资源。",
  );
} finally {
  await browser.close();
}
