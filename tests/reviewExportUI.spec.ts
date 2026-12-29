import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

async function load(page: Page) {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const store = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore;
    const s = store.getState();
    s.setPlayheadUs(3320000);
    s.setMark("in");
    s.setPlayheadUs(4320000);
    s.setMark("out");
    Object.assign(window, { beforeDelivery: store.getState() });
  });
  await page.keyboard.press("Control+e");
  const dialog = page.getByRole("dialog", { name: "出片检查" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function snapshotKept(page: Page) {
  const same = await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const store = (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore;
    const s = store.getState(),
      previous = (window as any).beforeDelivery;
    return [
      "project",
      "selectedShotId",
      "playheadUs",
      "marks",
      "undoStack",
      "redoStack",
      "busyLabel",
    ].every((k) => s[k] === previous[k]);
  });
  expect(same).toBe(true);
}

test("浏览器从出片检查导出两镜选段，字幕、画面和声音按同一范围裁切", async ({ page }, info) => {
  test.setTimeout(60000);
  const dialog = await load(page);
  await expect(dialog).toContainText("400 帧");
  await expect(dialog.getByRole("button", { name: /4 个镜头的台词/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await dialog.getByRole("button", { name: /4 个镜头的台词/ }).click();
  await expect(dialog.getByText("定位镜头")).toHaveCount(4);
  await dialog.getByRole("button", { name: "预览下一镜" }).click();
  await expect(dialog).toContainText("车窗倒影");
  await dialog.getByText("标记区间", { exact: true }).click();
  await expect(dialog).toContainText("26 帧");
  await dialog.getByLabel("输出尺寸").selectOption("640");
  await expect(dialog).toContainText("640 × 360");
  await dialog.getByLabel("附带 SRT 字幕").check();
  await expect(dialog).toContainText("出片检查通过");
  await expect(dialog).toContainText("ZIP");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "继续导出" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("晚潮-选段-审片.zip");
  const zip = info.outputPath("delivery.zip");
  await download.saveAs(zip);
  execFileSync("unzip", ["-q", zip, "-d", info.outputPath("review")]);
  const text = await readFile(info.outputPath("review", "Vedia.srt"), "utf8");
  expect(text).toBe(
    "1\n00:00:00,000 --> 00:00:00,680\n末班车贴着海岸走。\n\n2\n00:00:00,680 --> 00:00:01,040\n我还记得那扇窗。\n\n",
  );
  const path = info.outputPath("review", "Vedia.webm");
  const { streams } = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_streams", "-of", "json", path], {
      encoding: "utf8",
    }),
  );
  expect(streams[0]).toMatchObject({
    codec_name: "vp8",
    width: 640,
    height: 360,
    nb_read_frames: "26",
  });
  expect(streams[1]).toMatchObject({ codec_name: "opus", channels: 2, sample_rate: "48000" });
  const samples = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    path,
    "-map",
    "0:a:0",
    "-f",
    "s16le",
    "pipe:1",
  ]);
  expect(samples.length).toBe(49920 * 4);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await snapshotKept(page);
});

test("取消导出不触发下载，重试可只保存 WebM，窄屏不丢按钮", async ({ page }, info) => {
  test.setTimeout(60000);
  const dialog = await load(page);
  const received: string[] = [];
  page.on("download", (d) => received.push(d.suggestedFilename()));
  for (const [width, height] of [
    [990, 720],
    [680, 598],
    [390, 800],
    [320, 540],
  ]) {
    await page.setViewportSize({ width, height });
    const clipped = await dialog.evaluate((el) =>
      Array.from(
        el.querySelectorAll(
          "footer, .delivery-content, .delivery-field, .delivery-options, .delivery-shots",
        ),
      ).some((e) => e.scrollWidth > e.clientWidth + 1),
    );
    expect(clipped).toBe(false);
    await expect(dialog.getByText("仍然导出")).toBeInViewport();
  }
  await dialog.getByText("仍然导出").click();
  await page.getByRole("dialog", { name: "导出进度" }).getByText("取消导出").click();
  await expect(page.getByText(/已取消导出/)).toBeVisible();
  expect(received).toEqual([]);
  await snapshotKept(page);
  await page.keyboard.press("Control+e");
  await dialog.getByText("标记区间", { exact: true }).click();
  await dialog.getByLabel("输出尺寸").selectOption("640");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByText("仍然导出").click(),
  ]);
  expect(received).toEqual(["晚潮-选段.webm"]);
  const path = info.outputPath("review.webm");
  await download.saveAs(path);
  execFileSync("ffmpeg", ["-v", "error", "-i", path, "-f", "null", "-"]);
  await snapshotKept(page);
});
