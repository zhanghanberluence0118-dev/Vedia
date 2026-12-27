import { test, expect } from "@playwright/test";
import { envelope, monitorGain, ramps } from "../src/lib/audio";

test("音乐包络会贴合缩短的片尾，保留原请求时长", () => {
  const clip = { fade_in_us: 2e6, fade_out_us: 1e6 };
  expect(ramps(clip, 1.5e6)).toEqual({ head: 1e6, tail: 500000 });
  expect(envelope(clip, 1.5e6, 500000)).toBeCloseTo(0.5);
  expect(envelope(clip, 1.5e6, 1250000)).toBeCloseTo(0.5);
  expect(envelope(clip, 1.5e6, 1500000)).toBe(0);
  expect(envelope(clip, 4e6, 2e6)).toBe(1);
  expect(envelope({}, 1e6, 0)).toBe(1);
  expect(envelope({}, 1e6, -1)).toBe(0);
});

test("等比监听贯穿整集，排除静音和越界音乐", () => {
  const music = {
    id: "m",
    asset_id: "a",
    label: "",
    timeline_start_us: 3e6,
    trim_in_us: 0,
    trim_out_us: 1e6,
    volume: 2,
    muted: false,
  };
  expect(monitorGain([], [music], 9e6)).toBe(0.5);
  expect(monitorGain([], [music], 3e6)).toBe(1);
  expect(monitorGain([], [{ ...music, muted: true }], 9e6)).toBe(1);
});

test("短循环回跳精确定位，倒放静音，正放恢复倍率", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { syncMedia } = await import("/src/components/AudioClip.tsx");
    const el = {
      readyState: 4,
      paused: false,
      ended: false,
      currentTime: 0.15,
      volume: 1,
      muted: false,
      playbackRate: 1,
      pause() {
        this.paused = true;
      },
      play() {
        this.paused = false;
        return Promise.resolve();
      },
    };
    syncMedia(el, 0.15, true, 1);
    syncMedia(el, 0.1, true, 1);
    const jump = el.currentTime;
    syncMedia(el, 0.08, true, 1, -1);
    const reverse = [el.currentTime, el.muted, el.paused];
    syncMedia(el, 0.07, true, 0.4, 2);
    return [jump, reverse, el.currentTime, el.muted, el.volume, el.paused, el.playbackRate];
  });
  expect(result).toEqual([0.1, [0.08, true, true], 0.07, false, 0.4, false, 2]);
});

test("调音台独听只改变预览，音量和配乐淡变写入历史", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const asset = (id: string) => ({
      id,
      file_name: id,
      source_path: URL.createObjectURL(new Blob([])),
      kind: "audio",
      duration_us: 3e6,
      has_audio: true,
      thumbnail_path: null,
      width: null,
      height: null,
    });
    s.attachAssetsToShot(s.selectedShotId, "voice", [asset("台词.wav")]);
    s.addBgmAssets([asset("配乐.wav")]);
    s.setPlayheadUs(250000);
  });
  const mix = page.getByRole("button", { name: "调音台", exact: true });
  await mix.click();
  const panel = page.getByLabel("混音监听");
  await panel.getByRole("slider", { name: "配音音量" }).press("End");
  await expect(mix).toContainText("−6.0 dB");
  const readVolumes = () => page.locator("audio").evaluateAll((els) => els.map((el) => el.volume));
  await expect.poll(readVolumes).toEqual([1, 0.125]);
  await panel.getByRole("button", { name: "独听配乐" }).click();
  await expect.poll(readVolumes).toEqual([0, 0.125]);
  await panel.getByRole("button", { name: "关闭调音台" }).click();
  await page.getByRole("button", { name: "退出独听" }).click();
  await expect.poll(readVolumes).toEqual([1, 0.125]);
  await page.getByTitle("配乐定位与裁剪").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("淡入淡出预设").selectOption("0.5");
  await dialog.getByText("应用裁剪").click();
  await expect.poll(readVolumes).toEqual([1, 0.0625]);
  await page.keyboard.press("Control+z");
  await expect.poll(readVolumes).toEqual([1, 0.125]);
  await mix.click();
  await panel.getByRole("button", { name: "配音静音" }).click();
  await expect.poll(readVolumes).toEqual([0, 0.25]);
  await page.keyboard.press("Control+z");
  await expect.poll(readVolumes).toEqual([1, 0.125]);
});
