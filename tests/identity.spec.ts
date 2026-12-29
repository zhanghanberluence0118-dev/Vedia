import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

test("项目单标在小尺寸保留清晰的剪口，应用图标使用同一个轮廓", async ({ page }) => {
  const mark = readFileSync("src/assets/mark.svg", "utf8");
  const outline = mark.match(/<path d="([^"]+)"/)?.[1];
  expect(outline).toBeTruthy();
  expect(mark.match(/<path /g)).toHaveLength(1);
  expect(readFileSync("src/assets/vedia.svg", "utf8")).toContain('d="' + outline + '"');
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "工程管理", exact: true });
  const actual = trigger.locator("img");
  await expect
    .poll(() => actual.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  const marks = await actual.evaluate((img: HTMLImageElement) => {
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d")!;
    return [12, 16, 20, 24, 27, 32, 64].map((n) => {
      c.width = n;
      c.height = n;
      ctx.drawImage(img, 0, 0, n, n);
      const row = (y: number) => {
        const pixels = ctx.getImageData(0, Math.floor(n * y), n, 1).data;
        // Count the white intervals across the cut, then across the
        // continuous base. Ignore subpixel coverage on the very edge.
        let count = 0,
          on = false;
        for (let i = 3; i < pixels.length; i += 4) {
          const white = pixels[i] > 128;
          if (white && !on) count++;
          on = white;
        }
        return count;
      };
      return [n, row(0.34), row(0.73)];
    });
  });
  for (const [n, top, bottom] of marks) expect([top, bottom], n + " px").toEqual([2, 1]);
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "工程管理" });
  await expect(sheet.locator(".project-brand img").first()).toHaveAttribute(
    "src",
    (await actual.getAttribute("src"))!,
  );
  await expect(sheet.locator(".project-brand img")).toHaveCount(2);
});

test("固定栏按键和定位条在各个布局保留点击面积，时间线拖柄与实际顶边对齐", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("工程名称").fill("晚潮 · 试映长片版 第十一集 预览终稿");
  await page.getByLabel("工程名称").press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "晚潮 · 试映长片版 第十一集 预览终稿 · Vedia",
  );
  for (const [width, height] of [
    [1440, 900],
    [980, 720],
    [864, 640],
    [720, 580],
    [593, 800],
    [437, 820],
    [390, 844],
    [320, 610],
  ]) {
    await page.setViewportSize({ width, height });
    const valid = () =>
      page.evaluate(() => {
        const misses: string[] = [];
        const nodes = [
          document.querySelector(".doc-project"),
          document.querySelector(".doc-more"),
          document.querySelector(".doc-export button + button"),
          document.querySelector(".viewer-scrub"),
        ];
        for (const el of nodes) {
          if (!el) {
            misses.push("missing");
            continue;
          }
          const r = el.getBoundingClientRect();
          const center = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (
            r.width < 24 ||
            r.height < 24 ||
            r.right > innerWidth + 0.5 ||
            r.left < 0 ||
            !el.contains(center)
          )
            misses.push(el.className + " " + r.width + "x" + r.height);
        }
        const bar = document
          .querySelector('[data-divider="timeline"] [role="separator"]')!
          .getBoundingClientRect();
        const lane = document.querySelector("#workspace-timeline")!.getBoundingClientRect();
        if (
          Math.abs((bar.top + bar.bottom) / 2 - lane.top) > 1.5 ||
          Math.abs(bar.width - lane.width) > 1.5
        )
          misses.push("divider");
        return misses;
      });
    await expect.poll(valid, { message: width + "×" + height }).toEqual([]);
  }
});

test("浏览器的深浅图标和文档字标取自同一轮廓，16 像素仍能分辨剪口", async ({ page }) => {
  const outline = readFileSync("src/assets/mark.svg", "utf8").match(/<path d="([^"]+)"/)![1];
  for (const filename of [
    "src/assets/favicon.svg",
    "docs/brand/vedia-paper.svg",
    "docs/brand/vedia-ink.svg",
  ]) {
    const asset = readFileSync(filename, "utf8");
    expect(asset).toContain('d="' + outline + '"');
    expect(asset).not.toContain("<text");
  }
  await page.goto("/");
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    const result = await page.evaluate(async (theme) => {
      const url = document.querySelector<HTMLLinkElement>(
        'link[rel="icon"][type="image/svg+xml"]',
      )!.href;
      const img = new Image();
      img.style.colorScheme = theme;
      img.style.position = "fixed";
      img.style.top = "0";
      document.body.append(img);
      img.src = url;
      try {
        await img.decode();
        const c = document.createElement("canvas");
        c.width = c.height = 16;
        const ctx = c.getContext("2d")!;
        ctx.drawImage(img, 0, 0, 16, 16);
        const dots = (y: number) =>
          Array.from({ length: 16 }, (_, x) =>
            ctx.getImageData(x, y, 1, 1).data[3] > 128 ? "#" : "_",
          ).join("");
        return { top: dots(5), base: dots(11), tone: ctx.getImageData(7, 11, 1, 1).data[0] };
      } finally {
        img.remove();
      }
    }, theme);
    expect(result.top).toMatch(/^_+#+_+#+_+$/);
    expect(result.base).toMatch(/^_+#+_+$/);
    expect(result.tone).toBe(theme === "dark" ? 248 : 17);
  }
});
