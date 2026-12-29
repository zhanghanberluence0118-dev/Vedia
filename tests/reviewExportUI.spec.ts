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

test("按实际能力导出 H.264 和 AAC 选段，缺少任一编码器时保留声音并明确返回 WebM", async ({
  page,
}, info) => {
  test.setTimeout(80000);
  const panel = await load(page);
  const selected = panel.getByRole("radio", { name: "MP4", exact: true });
  await expect(panel.getByRole("radio", { name: "WebM", exact: true })).toBeChecked();
  await panel.getByText("标记区间", { exact: true }).click();
  await panel.getByLabel("输出尺寸").selectOption("640");
  await panel.getByLabel("附带 SRT 字幕").check();
  await selected.check();
  await expect(panel).toContainText("H.264");
  await expect(panel).toContainText("AAC");
  await expect(panel.getByText("正在核对…")).toHaveCount(0, { timeout: 25000 });
  const fallback = panel.getByRole("button", { name: "改用 WebM", exact: true });
  if (await fallback.count()) {
    await expect(panel.getByRole("alert")).toContainText(/(AAC|H\.264)/);
    await expect(panel.getByRole("button", { name: "暂时无法导出" })).toBeDisabled();
    await expect(selected).toBeChecked();
    await expect(panel.getByText("出片检查通过")).toHaveCount(0);
    await fallback.click();
    await expect(panel.getByRole("radio", { name: "WebM", exact: true })).toBeChecked();
    await expect(panel).toContainText("Opus");
    await expect(panel.getByLabel("附带 SRT 字幕")).toBeChecked();
    await expect(panel.getByRole("button", { name: "继续导出" })).toBeEnabled();
    await page.keyboard.press("Escape");
  } else {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      panel.getByRole("button", { name: "继续导出" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("晚潮-选段-审片.zip");
    const file = info.outputPath("av-review.zip");
    await download.saveAs(file);
    expect(execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n")).toEqual([
      "Vedia.mp4",
      "Vedia.srt",
    ]);
    execFileSync("unzip", ["-q", file, "-d", info.outputPath("av")]);
    const captions = await readFile(info.outputPath("av", "Vedia.srt"), "utf8");
    expect(captions).toContain("00:00:00,680 --> 00:00:01,040");
    const { streams } = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-count_frames",
          "-show_streams",
          "-of",
          "json",
          info.outputPath("av", "Vedia.mp4"),
        ],
        { encoding: "utf8" },
      ),
    );
    expect(streams[0]).toMatchObject({
      codec_name: "h264",
      width: 640,
      height: 360,
      nb_read_frames: "26",
    });
    expect(streams[1]).toMatchObject({ codec_name: "aac", sample_rate: "48000", channels: 2 });
    expect(Number(streams[0].duration)).toBeCloseTo(1.04, 4);
    expect(Number(streams[1].duration)).toBeCloseTo(1.04, 4);
  }
  await snapshotKept(page);
});

test("明确无声的工程可独立导出 MP4，文件扩展名和实际编码一致", async ({ page }, info) => {
  test.setTimeout(60000);
  const dialog = await load(page);
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    p.episodes[0].bgm_clips = [];
    store.getState().loadProject(p, null);
    store.getState().setMark("in");
    store.getState().setPlayheadUs(360000);
    store.getState().setMark("out");
    Object.assign(window, { beforeDelivery: store.getState() });
  });
  await page.keyboard.press("Control+e");
  await dialog.getByText("标记区间", { exact: true }).click();
  await expect(dialog).toContainText("无音轨");
  await dialog.getByRole("radio", { name: "MP4" }).check();
  await expect(dialog.getByText("正在核对…")).toHaveCount(0, { timeout: 20000 });
  if (await dialog.getByRole("button", { name: "改用 WebM" }).count()) {
    await expect(dialog.getByRole("alert")).toContainText("H.264");
    await expect(dialog.getByRole("button", { name: "暂时无法导出" })).toBeDisabled();
    return;
  }
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "仍然导出" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("晚潮-选段.mp4");
  const file = info.outputPath("still.mp4");
  await download.saveAs(file);
  const { streams } = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_streams", "-of", "json", file], {
      encoding: "utf8",
    }),
  );
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({
    codec_name: "h264",
    width: 1280,
    height: 720,
    nb_read_frames: "10",
  });
  await snapshotKept(page);
});

test("切换格式会取消检查，迟来的失败不能禁用 WebM 或越过已关闭的窗口", async ({ page }) => {
  const panel = await load(page);
  await page.evaluate(() => {
    let release!: (result: { supported: boolean }) => void;
    const pending = new Promise<{ supported: boolean }>((resolve) => (release = resolve));
    (window as any).releaseAvc = () => release({ supported: false });
    Object.defineProperty(window, "VideoEncoder", {
      value: class {
        static isConfigSupported() {
          (window as any).checkingAvc = true;
          return pending;
        }
      },
    });
  });
  await panel.getByRole("radio", { name: "MP4" }).check();
  await page.waitForFunction(() => (window as any).checkingAvc);
  await expect(panel.getByRole("button", { name: "正在核对…" })).toBeDisabled();
  await panel.getByRole("radio", { name: "WebM" }).check();
  await page.evaluate(() => (window as any).releaseAvc());
  await expect(panel.getByRole("button", { name: "仍然导出" })).toBeEnabled();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await page.evaluate(() => {
    let finish!: (result: { supported: boolean }) => void;
    const mock = window as any;
    mock.newProbe = new Promise((resolve) => (finish = resolve));
    mock.releaseAvc = () => finish({ supported: false });
    mock.checkingAvc = false;
    mock.VideoEncoder.isConfigSupported = () => {
      mock.checkingAvc = true;
      return mock.newProbe;
    };
  });
  await panel.getByRole("radio", { name: "MP4" }).check();
  await page.waitForFunction(() => (window as any).checkingAvc);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.evaluate(() => (window as any).releaseAvc());
  await page.keyboard.press("Control+e");
  await expect(panel.getByRole("radio", { name: "WebM" })).toBeChecked();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await snapshotKept(page);
});

test("高清须明确选用，输出纵向的实际画幅，保留音频且不改动工程", async ({ page }, info) => {
  test.setTimeout(65000);
  const dialog = await load(page);
  await expect(dialog.getByRole("option", { name: "高清" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const state = store.getState();
    state.updateProjectMeta({ aspect: "9:16" });
    state.setMark("clear");
    state.setPlayheadUs(120000);
    state.setMark("in");
    state.setPlayheadUs(440000);
    state.setMark("out");
    Object.assign(window, { beforeDelivery: store.getState() });
  });
  await page.keyboard.press("Control+e");
  await dialog.getByText("标记区间", { exact: true }).click();
  const input = dialog.getByLabel("输出尺寸");
  await expect(input).toHaveValue("0");
  await expect(dialog.getByLabel("像素尺寸")).toHaveText("720 × 1280");
  await input.selectOption("1920");
  await expect(dialog.getByLabel("像素尺寸")).toHaveText("1080 × 1920");
  await expect(dialog).toContainText("最多 20 秒");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    dialog.getByRole("button", { name: "仍然导出" }).click(),
  ]);
  const file = info.outputPath("portrait.webm");
  await download.saveAs(file);
  const { streams } = JSON.parse(
    execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_streams", "-of", "json", file], {
      encoding: "utf8",
    }),
  );
  expect(streams[0]).toMatchObject({
    codec_name: "vp8",
    width: 1080,
    height: 1920,
    nb_read_frames: "9",
  });
  expect(streams[1]).toMatchObject({ codec_name: "opus", sample_rate: "48000", channels: 2 });
  await snapshotKept(page);
});

test("高清超帧数后允许改选区间或标准尺寸，恢复可用并重新验证 MP4 编码能力", async ({ page }) => {
  const dialog = await load(page);
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved Vite module.
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const state = store.getState();
    const project = structuredClone(state.project);
    Object.assign(project.settings, { width: 3840, height: 2160, fps: "60/1" });
    state.loadProject(project, null);
    state.setMark("in");
    state.setPlayheadUs(300000);
    state.setMark("out");
    const mock = window as any;
    mock.checked = [];
    Object.defineProperty(window, "VideoEncoder", {
      value: class {
        static async isConfigSupported(config: { width: number }) {
          mock.checked.push(config.width);
          return { supported: false };
        }
      },
    });
    mock.beforeDelivery = store.getState();
  });
  await page.keyboard.press("Control+e");
  const input = dialog.getByLabel("输出尺寸");
  await expect(dialog.getByLabel("像素尺寸")).toHaveText("1280 × 720");
  await input.selectOption("1920");
  await expect(dialog.getByLabel("像素尺寸")).toHaveText("1920 × 1080");
  await expect(dialog.getByRole("alert")).toContainText("600 帧");
  await expect(dialog.getByRole("button", { name: "暂时无法导出" })).toBeDisabled();
  await dialog.getByRole("radio", { name: "MP4" }).check();
  expect(await page.evaluate(() => (window as any).checked)).toEqual([]);
  await dialog.getByText("标记区间", { exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).checked)).toContain(1920);
  await input.selectOption("0");
  await expect.poll(() => page.evaluate(() => (window as any).checked)).toContain(1280);
  await dialog.getByRole("button", { name: "改用 WebM" }).click();
  await dialog.getByText("整集", { exact: true }).click();
  await expect(dialog.getByRole("button", { name: "仍然导出" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await snapshotKept(page);
});
