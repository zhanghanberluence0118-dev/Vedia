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
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const logo = page.getByRole("button", { name: "工程管理" }).locator("img");
  await expect.poll(() => logo.evaluate((i) => i.naturalWidth)).toBeGreaterThan(0);
  const video = page.getByLabel("节目监视器").locator("video").first();
  await expect(video).toHaveAttribute("src", /^blob:/);
  const source = await video.getAttribute("src");
  if (await video.evaluate((v) => v.canPlayType('video/mp4; codecs="avc1.64001f"'))) {
    await expect.poll(() => video.evaluate((v) => v.videoWidth)).toBe(1280);
    await page.keyboard.press("Space");
    await expect.poll(() => video.evaluate((v) => v.currentTime)).toBeGreaterThan(0.2);
    await page.keyboard.press("k");
  }
  await page.keyboard.press("Home");
  await page.keyboard.press("2");
  await expect(video).not.toHaveAttribute("src", source);
  await page.keyboard.press("Control+z");
  await expect(video).toHaveAttribute("src", source);
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
  console.log("离线示例启动、切换、撤销均正常。未请求外部资源。");
} finally {
  await browser.close();
}
