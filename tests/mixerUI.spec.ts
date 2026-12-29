import { expect, test, type Page } from "@playwright/test";

async function openMix(page: Page) {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  await page.getByRole("button", { name: "调音台", exact: true }).click();
  return page.getByLabel("混音监听");
}

test("调音台窄窗不越界，无声轨不可独听，键盘调节、切换单位与还原保留撤销边界", async ({ page }) => {
  await page.setViewportSize({ width: 330, height: 604 });
  const panel = await openMix(page);
  await expect(panel).toBeFocused();
  await expect(panel.getByRole("button", { name: "独听原声" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "独听配音" })).toBeDisabled();
  const button = (name: string) => panel.getByRole("button", { name, exact: true });
  await button("检查峰值").click();
  const result = panel.getByLabel("混音峰值结果");
  await expect(result).toContainText("48 kHz");
  await expect(result).toContainText("00:05.100");
  await expect(result).toContainText("−9.9 dBFS");
  for (const [width, height] of [
    [330, 604],
    [1136, 684],
    [375, 500],
    [1456, 832],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        panel.evaluate((el) => {
          const b = el.getBoundingClientRect();
          return (
            b.left >= 0 &&
            b.right <= innerWidth &&
            b.bottom <= innerHeight - 8 &&
            el.scrollWidth <= el.clientWidth + 1
          );
        }),
      )
      .toBe(true);
  }
  const volume = panel.getByRole("slider", { name: "配乐 1音量", exact: true });
  await volume.press("Shift+ArrowRight");
  await expect(volume).toHaveAttribute("aria-valuetext", "84%");
  await expect(result).toBeHidden();
  await volume.press("ArrowLeft");
  await expect(volume).toHaveAttribute("aria-valuetext", "83%");
  await button("以分贝显示音量").click();
  await expect(volume).toHaveAttribute("aria-valuetext", "−1.6 dB");
  await button("配乐 1恢复至 100%").click();
  await expect(volume).toHaveAttribute("aria-valuetext", "0.0 dB");
  await page.keyboard.press("Control+z");
  await expect(volume).toHaveAttribute("aria-valuetext", "−1.6 dB");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page.getByRole("button", { name: "调音台", exact: true })).toBeFocused();
});

test("桌面峰值任务可独立取消，迟到结果、关闭和改音量绝不重用旧报告", async ({ page }) => {
  const panel = await openMix(page);
  await page.evaluate(() => {
    const w = window as any;
    w.requests = [];
    w.cancelled = [];
    w.__TAURI_INTERNALS__ = {
      convertFileSrc: (p: string) => p,
      invoke: async (cmd: string, args: any) => {
        if (cmd === "cancel_mix") {
          w.cancelled.push(args.jobId);
          return;
        }
        if (cmd === "analyze_mix") return new Promise((done) => w.requests.push({ ...args, done }));
      },
    };
    w.finish = (n: number) =>
      w.requests[n].done({
        left: 1,
        right: 0,
        peakUs: 1e6 + n * 10000,
        firstOverUs: null,
        samples: 768000,
        overSamples: 0,
        sampleRate: 48000,
      });
  });
  const measure = () => panel.getByRole("button", { name: "检查峰值", exact: true }).click();
  const cancel = panel.getByRole("button", { name: "取消检查峰值" });
  const result = panel.getByLabel("混音峰值结果");
  const canceled = () => page.evaluate(() => (window as any).cancelled.length);
  await measure();
  await cancel.click();
  await expect.poll(canceled).toBe(1);
  await measure();
  await page.evaluate(() => (window as any).finish(0));
  await expect(cancel).toBeVisible();
  await expect(result).toBeHidden();
  await page.evaluate(() => (window as any).finish(1));
  await expect(result).toContainText("00:01.010");
  await measure();
  await panel.getByRole("slider", { name: "配乐 1音量" }).press("End");
  await expect.poll(canceled).toBe(2);
  await page.evaluate(() => (window as any).finish(2));
  await expect(result).toBeHidden();
  await measure();
  await page.keyboard.press("Escape");
  await expect.poll(canceled).toBe(3);
  await page.evaluate(() => (window as any).finish(3));
  await page.getByRole("button", { name: "调音台", exact: true }).click();
  await expect(result).toBeHidden();
  const methods = await page.evaluate(() => {
    const w = window as any;
    const ids = w.requests.map((r: any) => r.jobId);
    return {
      count: new Set(ids).size,
      range: w.requests[0].range,
      first: w.requests[0].project.name,
      indices: w.cancelled.map((id: string) => ids.indexOf(id)),
    };
  });
  expect(methods).toEqual({
    count: 4,
    range: { startUs: 0, endUs: 16000000 },
    first: "晚潮",
    indices: [0, 2, 3],
  });
});
