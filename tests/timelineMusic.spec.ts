import { expect, test, type Page } from "@playwright/test";

const timeline = (page: Page) => page.getByRole("region", { name: "粗剪时间线" });
const music = (page: Page) => timeline(page).getByRole("button", { name: /^配乐片段 / });

async function read(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    return {
      clips: s.project.episodes[0].bgm_clips,
      history: s.undoStack.length,
      ids: s.selectedShotIds,
      time: s.playheadUs,
    };
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const { openExampleProject } = await import("/src/lib/example.ts");
    useWorkbenchStore.getState().loadProject(await openExampleProject(), null);
  });
  await expect(music(page)).toHaveCount(3);
});

test("三条配乐在时间轴独立叠放，拖动与逐帧调位只改目标，取消不写历史", async ({ page }) => {
  const clips = music(page);
  const rects = await clips.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  expect(rects[0].bottom).toBeLessThanOrEqual(rects[1].top);
  expect(rects[1].bottom).toBeLessThanOrEqual(rects[2].top);
  const audio = await read(page);
  const [first, second, third] = audio.clips;
  const scale = rects[0].width / (first.trim_out_us - first.trim_in_us);
  expect(rects[1].x - rects[0].x).toBeCloseTo(second.timeline_start_us * scale, 1);
  const x = rects[1].x + rects[1].width / 2;
  const y = rects[1].y + rects[1].height / 2;
  for (const cancel of [true, false]) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 1e6 * scale, y, { steps: 3 });
    await expect(timeline(page).getByRole("status")).toContainText(second.label);
    expect(await read(page)).toEqual(audio);
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    if (cancel) expect(await read(page)).toEqual(audio);
  }
  const after = await read(page);
  expect(after).toEqual({
    ...audio,
    history: audio.history + 1,
    clips: [first, { ...second, timeline_start_us: second.timeline_start_us + 1e6 }, third],
  });
  await page.keyboard.press("Control+z");
  expect(await read(page)).toEqual(audio);
  await clips.nth(1).press("ArrowLeft");
  expect((await read(page)).clips[1].timeline_start_us).toBe(second.timeline_start_us - 40000);
  await clips.nth(1).press("Delete");
  await expect(page.getByRole("dialog", { name: "删除镜头" })).toHaveCount(0);
});

test("切换配乐保留各自的音量和静音，精确试听能安全退出过期工程", async ({ page }) => {
  const area = timeline(page);
  const initial = await read(page);
  const [first, second, third] = initial.clips;
  await music(page).nth(1).click();
  const picker = area.getByLabel("选择要调节的配乐");
  await expect(picker).toHaveValue(second.id);
  await area.getByTitle("静音/取消静音").click();
  await picker.selectOption(third.id);
  await area.getByRole("slider", { name: "配乐音量" }).press("Home");
  const changed = await read(page);
  expect(changed.clips).toEqual([first, { ...second, muted: true }, { ...third, volume: 0 }]);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().setPlayheadUs(1234567);
  });
  await area.getByTitle("配乐定位与裁剪").click();
  const dialog = page.getByRole("dialog", { name: "配乐定位与裁剪" });
  await dialog.getByText("对齐播放头").click();
  await expect(dialog.getByLabel("本集起点")).toHaveValue("1.234567");
  await dialog.getByLabel("素材入点").fill("1");
  await dialog.getByLabel("试听位置").press("ArrowRight");
  await expect(dialog.getByLabel("试听位置")).toHaveValue("1040000");
  await dialog.getByText("试听 / 暂停").click();
  const paused = () => dialog.locator("audio").evaluate((el: HTMLAudioElement) => el.paused);
  await expect.poll(paused).toBe(false);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().updateProjectMeta({ name: "另一版" });
  });
  await expect.poll(paused).toBe(true);
  await expect(dialog.getByText("应用裁剪")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect((await read(page)).clips).toEqual(changed.clips);
});

test("多轨音频区域保留原生横向滚动，轨道过多只在局部上下滚动", async ({ page }) => {
  const area = timeline(page);
  await page.keyboard.press("Equal");
  await page.keyboard.press("Equal");
  const stack = area.locator(".vtl-music");
  const viewport = area.locator(".vtl-scroll");
  const left = () => viewport.evaluate((el) => el.scrollLeft);
  const box = (await stack.boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 12);
  await page.mouse.wheel(150, 0);
  await expect.poll(left).toBeGreaterThan(100);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    s.addBgmAssets(s.project.assets.filter((a) => a.kind === "audio"));
  });
  await expect(music(page)).toHaveCount(6);
  const before = await left();
  await page.mouse.wheel(0, 100);
  await expect.poll(() => stack.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await left()).toBe(before);
  await expect(area.getByLabel("字幕校对")).toBeInViewport();
});

test("窄窗调音浮层和定位表单可在视口内操作", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const area = timeline(page);
  await area.getByLabel("选择并调节配乐").click();
  await expect(area.getByLabel("收起配乐工具")).toBeInViewport({ ratio: 1 });
  await area.getByTitle("配乐定位与裁剪").click();
  const dialog = page.getByRole("dialog", { name: "配乐定位与裁剪" });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await dialog.getByText("取消").click();
  await area.getByLabel("收起配乐工具").click();
  await expect(area.getByLabel("选择并调节配乐")).toBeFocused();
});
