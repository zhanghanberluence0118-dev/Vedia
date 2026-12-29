import { test, expect, type Page } from "@playwright/test";
import { measureMix, peakLabel } from "../src/lib/mixAnalysis";

test("峰值取左右绝对最大值的首次位置，满刻度不算超限，同一样本两声道只计一次", () => {
  const range = { startUs: 1_000_004, endUs: 1_000_102 };
  const report = measureMix(
    Float32Array.of(1, -1.125, 0, 1.25, 0),
    Float32Array.of(-1, 1.125, -1.25, 0, -1),
    48_000,
    range,
  );
  expect(report).toEqual({
    left: 1.25,
    right: 1.25,
    peakUs: 1_000_042,
    firstOverUs: 1_000_021,
    overSamples: 3,
    samples: 5,
    sampleRate: 48_000,
  });
  expect(peakLabel(0)).toBe("−∞");
  expect(peakLabel(0.5)).toBe("−6.0");
  expect(peakLabel(1)).toBe("0.0");
  expect(peakLabel(2)).toBe("+6.0");
  expect(measureMix(new Float32Array(5), new Float32Array(5), 48000, range)).toMatchObject({
    left: 0,
    right: 0,
    peakUs: range.startUs,
    firstOverUs: null,
    overSamples: 0,
  });
  const quiet = { startUs: 1_000_012, endUs: 1_000_116 };
  expect(measureMix(new Float32Array(5), new Float32Array(5), 48000, quiet).peakUs).toBe(quiet.startUs);
  expect(() => measureMix(Float32Array.of(1), Float32Array.of(NaN), 48000, range)).toThrow(/无效采样/);
  expect(() => measureMix(Float32Array.of(1, 2), Float32Array.of(3), 48000, range)).toThrow(/不完整/);
});

async function loadMix(page: Page) {
  await page.goto("/");
  await page.evaluate(async () => {
    const { blankProject, useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
    const { registerBrowserBlob } = await import("/src/lib/browserMedia.ts");
    // Three isolated stereo impulses. One coincides with the end of a fade.
    const frames = 48000;
    const data = new Uint8Array(44 + frames * 4);
    const w = new DataView(data.buffer);
    const text = new TextEncoder();
    data.set(text.encode("RIFF"));
    w.setUint32(4, data.length - 8, true);
    data.set(text.encode("WAVEfmt "), 8);
    w.setUint32(16, 16, true);
    w.setUint16(20, 1, true);
    w.setUint16(22, 2, true);
    w.setUint32(24, frames, true);
    w.setUint32(28, frames * 4, true);
    w.setUint16(32, 4, true);
    w.setUint16(34, 16, true);
    data.set(text.encode("data"), 36);
    w.setUint32(40, data.length - 44, true);
    w.setInt16(44 + 4800 * 4, 24576, true);
    w.setInt16(44 + 7200 * 4 + 2, -28672, true);
    w.setInt16(44 + 24000 * 4, 16384, true);
    w.setInt16(44 + 24000 * 4 + 2, 16384, true);
    const path = registerBrowserBlob(new File([data], "单击.wav", { type: "audio/wav" }));
    const project = blankProject();
    const asset = {
      id: "click",
      source_path: path,
      kind: "audio",
      file_name: "单击.wav",
      duration_us: 1000000,
      has_audio: true,
      width: null,
      height: null,
      thumbnail_path: null,
    };
    project.assets = [asset];
    const shot = project.episodes[0].scenes[0].shots[0];
    const clip = {
      asset_id: asset.id,
      trim_in_us: 0,
      trim_out_us: 1000000,
      label: "原版",
      volume: 1,
      muted: false,
    };
    shot.voice_takes = [
      { ...clip, id: "speech", rating: "normal", note: "", created_at: project.created_at },
    ];
    shot.active_voice_id = "speech";
    project.episodes[0].bgm_clips = [
      { ...clip, label: "淡入", id: "fade", fade_in_us: 200000, timeline_start_us: 0 },
    ];
    s.getState().loadProject(project, null);
  });
}

test("本地 WAV 混音与导出使用同一时间线，选段不重启淡入，尊重单轨静音及取消", async ({ page }) => {
  await loadMix(page);
  const data = await page.evaluate(async () => {
    const { useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
    const { analyzeBrowserMix } = await import("/src/lib/mixAnalysis.ts");
    const p = s.getState().project;
    const analyze = (startUs = 0, signal = new AbortController().signal) =>
      analyzeBrowserMix(p, { startUs, endUs: 1e6 }, signal);
    const full = await analyze();
    const part = await analyze(125000);
    const controller = new AbortController();
    controller.abort();
    const aborted = await analyze(0, controller.signal).then(
      () => "completed",
      (e) => e.name,
    );
    s.getState().updateBgm("fade", { muted: true });
    const solo = await analyzeBrowserMix(
      s.getState().project,
      { startUs: 0, endUs: 1e6 },
      new AbortController().signal,
    );
    const silent = structuredClone(s.getState().project);
    silent.episodes[0].scenes[0].shots[0].voice_takes[0].volume = 0;
    const issue = await analyzeBrowserMix(
      silent,
      { startUs: 0, endUs: 1e6 },
      new AbortController().signal,
    ).then(
      () => "completed",
      (e) => e.message,
    );
    return { full, part, aborted, solo, issue };
  });
  expect(data.full).toMatchObject({
    left: 1.125,
    right: 1.53125,
    peakUs: 150000,
    firstOverUs: 100000,
    overSamples: 2,
    samples: 48000,
    sampleRate: 48000,
  });
  expect(data.part).toMatchObject({
    left: 1,
    right: 1.53125,
    peakUs: 150000,
    firstOverUs: 150000,
    overSamples: 1,
    samples: 42000,
  });
  expect(data.aborted).toBe("AbortError");
  expect(data.solo).toMatchObject({
    left: 0.75,
    right: 0.875,
    peakUs: 150000,
    firstOverUs: null,
    overSamples: 0,
  });
  expect(data.issue).toContain("没有可听的声音");
});

test("8、16、24、32 位 PCM 按二进制满刻度读取，两侧符号和最小负值保持精确", async () => {
  const { pcmSample } = await import("../src/lib/browserMediaWaveform");
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  for (let width = 1; width <= 4; width++) {
    const full = 2 ** (8 * width - 1);
    for (const n of [-full, -full / 2, -1, 0, 1, full / 2, full - 1]) {
      view.setInt32(1, width === 1 ? n + 128 : n, true);
      expect(pcmSample(view, 1, width, false)).toBe(n / full);
    }
  }
  view.setFloat32(1, -1.25, true);
  expect(pcmSample(view, 1, 4, true)).toBe(-1.25);
});

test("检查导出峰值不受独听干扰，回听可分别定位首次超限和最高点，调音后旧数值失效", async ({ page }) => {
  await loadMix(page);
  const hit = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const panel = page.getByLabel("混音监听");
  const result = panel.getByLabel("混音峰值结果");
  const state = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState();
      return { time: s.playheadUs, undo: s.undoStack.length, marked: s.marks };
    });
  await hit("调音台");
  await hit("独听配乐");
  await hit("检查峰值");
  await expect(result).toContainText("2 个采样帧超限");
  await expect(result).toContainText("+3.7 dBFS");
  await hit("定位首次超限");
  expect(await state()).toMatchObject({ time: 100000, undo: 0 });
  await hit("定位最高峰");
  expect(await state()).toMatchObject({ time: 150000, undo: 0 });
  await hit("配乐 1静音");
  await expect(result).toBeHidden();
  await hit("检查峰值");
  await expect(result).toContainText("−1.2 dBFS");
  await expect(result).not.toContainText("超限");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setMark("in");
  });
  await expect(result).not.toBeVisible();
  await expect(panel).toContainText("选段采样峰值");
  expect(await state()).toMatchObject({ undo: 1, marked: { startUs: 160000 } });
});
