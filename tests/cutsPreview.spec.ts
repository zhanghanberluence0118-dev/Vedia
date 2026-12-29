import { expect, test, type Locator, type Page } from "@playwright/test";

const button = (container: Locator | Page, name: string) =>
  container.getByRole("button", { name, exact: true });
async function example(page: Page) {
  await page.goto("/?example=last-train");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
}
async function open(page: Page) {
  const toggle = page.getByRole("button", { name: /^剪辑方案/ });
  if (!(await toggle.count())) await button(page, "分镜列表").click();
  await toggle.click();
  const cuts = page.getByRole("dialog", { name: "整集剪辑方案", exact: true });
  const viewer = page.getByRole("dialog", { name: "方案预览", exact: true });
  await expect(cuts).toBeVisible();
  return { cuts, viewer };
}
function playing(media: Locator) {
  return media.evaluate(
    (el: HTMLMediaElement) => el.readyState >= 2 && !el.paused && el.currentTime > 0,
  );
}
function landed(media: Locator, time: number) {
  return media.evaluate(
    (el: HTMLMediaElement, value: number) =>
      el.readyState >= 2 && !el.seeking && el.paused && Math.abs(el.currentTime - value) < 0.002,
    time,
  );
}

test("检查方案原片的入点、尾帧和两版字幕，播放不动工作区且关闭后释放媒体", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await example(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().setPlayheadUs(1234000);
    const s = store.getState();
    Object.assign(window, {
      baseline: { project: s.project, selected: s.selectedShotId, history: s.undoStack },
    });
  });
  const { cuts, viewer } = await open(page);
  const video = viewer.locator("video");
  const position = viewer.getByRole("slider", { name: "方案播放位置" });
  const start = button(cuts, "预览左侧方案");
  await cuts.getByRole("button", { name: /^留白版/ }).click();
  await start.click();
  await expect(button(viewer, "暂停方案")).toBeFocused();
  await expect.poll(() => playing(video)).toBe(true);
  await expect.poll(() => playing(viewer.locator("audio").first())).toBe(true);
  await page.keyboard.press("Space");
  await expect(button(viewer, "播放方案")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(position).toHaveValue("3520000");
  await expect.poll(() => landed(video, 0.48)).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveValue("3560000");
  await expect.poll(() => landed(video, 0.52)).toBe(true);
  await page.keyboard.press("End");
  await expect(position).toHaveValue("15040000");
  await expect.poll(() => landed(video, 3.96)).toBe(true);
  await expect(viewer).toContainText("那把白伞，我认识。");
  await button(viewer, "方案字幕").click();
  await expect(viewer).not.toContainText("那把白伞，我认识。");
  await button(viewer, "方案静音").click();
  await button(viewer, "播放方案").click();
  await expect.poll(() => playing(video)).toBe(true);
  await expect
    .poll(() =>
      viewer
        .locator("video,audio")
        .evaluateAll((els: HTMLMediaElement[]) => els.filter((el) => !el.paused && !el.muted).length),
    )
    .toBe(0);
  const held = await viewer.locator("video,audio").elementHandles();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(start).toBeFocused();
  for (const el of held)
    await expect
      .poll(() =>
        el.evaluate((m: HTMLMediaElement) => !m.isConnected && m.paused && !m.hasAttribute("src")),
      )
      .toBe(true);
  for (const [side, id, text] of [
    ["左侧方案", "7", "那把白伞，我认识。"],
    ["右侧剪辑", "6", "对面站着的，是三年前的我。"],
  ]) {
    const trigger = button(cuts, "从" + side + "第 4 镜开始预览");
    await trigger.click();
    await expect.poll(() => playing(video)).toBe(true);
    expect(
      await video.evaluate(async (el: HTMLVideoElement) => {
        const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
        return store.getState().project.assets.find((a) => a.source_path === el.currentSrc)?.id;
      }),
    ).toBe(id);
    await expect(viewer).toContainText(text);
    if (id === "7") {
      await page.keyboard.press("Space");
      const before = await position.inputValue();
      const player = await video.elementHandle();
      await page.keyboard.press("b");
      await expect(viewer).toContainText("对面站着的，是三年前的我。");
      await expect(position).toHaveValue(before);
      await expect.poll(() => landed(video, (Number(before) - 11040000) / 1e6)).toBeTruthy();
      await page.keyboard.press("a");
      await expect(viewer).toContainText(text);
      await expect(position).toHaveValue(before);
      expect(await player!.evaluate((el) => el.isConnected)).toBe(true);
      await expect(video).toHaveCount(1);
    }
    await button(viewer, "关闭方案预览").click();
    await expect(trigger).toBeFocused();
  }
  expect(
    await page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState(),
        base = (window as any).baseline;
      return [
        s.playheadUs,
        s.isPlaying,
        s.selectedShotId === base.selected,
        s.project === base.project,
        s.undoStack === base.history,
      ];
    }),
  ).toEqual([1234000, false, true, true, true]);
});

test("一次播放穿过空镜，预留的声音播放器承接七秒后才出现的配音", async ({ page }) => {
  await example(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    const shots = project.episodes[0].cuts[0].scenes.flatMap((s) => s.shots);
    shots[1].active_picture_id = null;
    shots[1].picture_takes = [];
    shots[1].fallback_duration_us = 3520000;
    const voice = { ...shots[2].picture_takes[0], id: "delay", asset_id: "tick", trim_out_us: 3000000 };
    shots[2].active_voice_id = voice.id;
    shots[2].voice_takes = [voice];
    store.getState().loadProject(project, null);
  });
  const { cuts, viewer } = await open(page);
  await button(cuts, "预览左侧方案").click();
  // Polling or injecting scripts renews WebKit's transient user activation.
  // Allow the first two shots to pass without any new gesture.
  await page.waitForTimeout(8350);
  const result = await viewer.evaluate(async (el) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    const media = Array.from(el.querySelectorAll<HTMLMediaElement>("video,audio"));
    const currentId = (m: HTMLMediaElement) =>
      s.project.assets.find((a) => a.source_path === m.currentSrc)?.id;
    return {
      playing: media
        .filter((m) => !m.paused && !m.muted && m.volume > 0)
        .map(currentId)
        .sort(),
      pausedMain: !s.isPlaying,
    };
  });
  expect(result.playing).toEqual(["5", "rail", "rain", "tick"]);
  expect(result.pausedMain).toBe(true);
  await page.keyboard.press("Space");
  await expect
    .poll(() =>
      viewer
        .locator("video,audio")
        .evaluateAll((els: HTMLMediaElement[]) => els.every((m) => m.paused)),
    )
    .toBe(true);
});

test("当前播放被拒会提示，取消或过期的播放拒绝不能打断新定位", async ({ page }) => {
  await example(page);
  const { cuts, viewer } = await open(page);
  await page.evaluate(() => {
    const original = HTMLMediaElement.prototype.play;
    let mode = "deny",
      calls = 0;
    const pending: ((error: DOMException) => void)[] = [];
    HTMLMediaElement.prototype.play = function () {
      if (
        !(this instanceof HTMLVideoElement) ||
        !this.closest('[aria-label="方案预览"]') ||
        mode === "play"
      )
        return original.call(this);
      calls++;
      if (mode === "deny") return Promise.reject(new DOMException("Denied", "NotAllowedError"));
      return new Promise<void>((_, reject) => pending.push(reject));
    };
    Object.assign(window, {
      permissions: {
        get calls() {
          return calls;
        },
        get waiting() {
          return pending.length;
        },
        set next(value: string) {
          mode = value;
        },
        reject(reason: string, count = pending.length) {
          for (const reject of pending.splice(0, count)) reject(new DOMException("Stopped", reason));
        },
      },
    });
  });
  await button(cuts, "预览左侧方案").click();
  await expect(viewer.getByRole("status")).toContainText("浏览器已暂停播放");
  await expect(button(viewer, "播放方案")).toBeVisible();
  expect(await page.evaluate(() => (window as any).permissions.calls)).toBeLessThan(5);
  const waiting = () => page.evaluate(() => (window as any).permissions.waiting);
  await page.evaluate(() => {
    (window as any).permissions.next = "hold";
  });
  await button(viewer, "播放方案").click();
  await expect.poll(waiting).toBeGreaterThan(0);
  await page.evaluate(() => (window as any).permissions.reject("AbortError"));
  await expect.poll(waiting).toBeGreaterThan(0);
  await page.keyboard.press("ArrowRight");
  await expect(button(viewer, "播放方案")).toBeVisible();
  const older = await waiting();
  await button(viewer, "播放方案").click();
  await expect.poll(waiting).toBeGreaterThan(older);
  // The superseded and current attempts use the same element and source.
  await page.evaluate((older) => {
    const p = (window as any).permissions;
    p.next = "play";
    p.reject("NotAllowedError", older);
    p.reject("AbortError");
  }, older);
  await expect.poll(() => playing(viewer.locator("video"))).toBe(true);
  await expect(viewer.getByRole("status")).toHaveCount(0);
  await expect(button(viewer, "暂停方案")).toBeVisible();
});

async function openShiftedPair(page: Page, fps?: string) {
  await example(page);
  await page.evaluate(async (fps) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    if (fps) project.settings.fps = fps;
    const duration = fps ? Math.round(10e6 / Number(fps)) : 400000;
    const shots = project.episodes[0].scenes[0].shots;
    shots[0].picture_takes[0].trim_out_us = 2000000;
    Object.assign(shots[1].picture_takes[0], { trim_in_us: 800000, trim_out_us: 800000 + duration });
    shots.splice(2, 1);
    store.getState().loadProject(project, null);
  }, fps);
  const { cuts, viewer } = await open(page);
  await button(cuts, "预览左侧方案").click();
  const video = viewer.locator("video");
  const position = viewer.getByRole("slider", { name: "方案播放位置" });
  await expect(button(viewer, "暂停方案")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => landed(video, 0.48)).toBe(true);
  return { video, viewer, position };
}

async function pressDuringSeek(video: Locator, ...keys: string[]) {
  await video.evaluate((el: HTMLVideoElement, keys: string[]) => {
    const proto = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime")!;
    const record: { time: number; overlapping: boolean }[] = [];
    Object.assign(window, { issuedSeeks: record });
    const button = el.closest("dialog")!.querySelector("button")!;
    function pressNext() {
      const key = keys.shift();
      if (!key) return;
      const code = key.length === 1 ? "Key" + key.toUpperCase() : key;
      button.dispatchEvent(
        new KeyboardEvent("keydown", { code, key, bubbles: true, cancelable: true }),
      );
      queueMicrotask(pressNext);
    }
    Object.defineProperty(el, "currentTime", {
      ...proto,
      set(value: number) {
        record.push({ time: value, overlapping: el.seeking });
        proto.set!.call(el, value);
        // Send input as soon as the 520 ms frame is requested, before the
        // browser can deliver its asynchronous seeked event.
        if (record.length === 1) queueMicrotask(pressNext);
      },
    });
  }, keys);
}

test("同源两版交错定位，解码前一帧时只接受最后一次请求", async ({ page }) => {
  const { video, position } = await openShiftedPair(page);
  await pressDuringSeek(video, "b");
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveValue("2040000");
  await expect.poll(() => landed(video, 0.84)).toBe(true);
  expect(await page.evaluate(() => (window as any).issuedSeeks)).toEqual([
    { time: 0.52, overlapping: false },
    { time: 0.84, overlapping: false },
  ]);
});

test("切换方案后立即跳到新素材，旧定位不会抢回画面或阻止继续播放", async ({ page }) => {
  const { video, position } = await openShiftedPair(page);
  await pressDuringSeek(video, "b", "ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveValue("2400000");
  await expect.poll(() => landed(video, 0)).toBe(true);
  expect(
    await video.evaluate(async (el: HTMLVideoElement) => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      return store.getState().project.assets.find((a) => a.source_path === el.currentSrc)?.id;
    }),
  ).toBe("6");
  await page.keyboard.press("Space");
  await expect.poll(() => playing(video)).toBe(true);
});

test("A/B 跟随镜头而非绝对时间，短裁剪停在该镜的最后一帧，缺镜则提示", async ({ page }) => {
  const { video, viewer, position } = await openShiftedPair(page);
  await page.keyboard.press("ArrowRight");
  await expect(position).toHaveValue("3560000");
  await page.keyboard.press("b");
  await expect(position).toHaveValue("2040000");
  await expect.poll(() => landed(video, 0.84)).toBe(true);
  await page.keyboard.press("a");
  await expect(position).toHaveValue("3560000");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(position).toHaveValue("3960000");
  await page.keyboard.press("b");
  await expect(position).toHaveValue("2360000");
  await expect.poll(() => landed(video, 1.16)).toBe(true);
  await page.keyboard.press("a");
  await page.keyboard.press("ArrowDown");
  await expect(position).toHaveValue("7040000");
  await page.keyboard.press("b");
  await expect(position).toHaveValue("6400000");
  await expect(viewer.getByRole("status")).toContainText("另一版没有这一镜");
});

test("24 fps 的十帧片段在微秒取整后仍不会切到下一镜", async ({ page }) => {
  const { video, position } = await openShiftedPair(page, "24");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("b");
  // The out point rounds up to 416667 µs. The final frame starts at 375000.
  await expect(position).toHaveValue("2375000");
  await expect.poll(() => landed(video, 1.175)).toBe(true);
});

test("首次挂载就按下一镜，旧的首镜元数据和播放时钟不会抢回定位", async ({ page }) => {
  await example(page);
  const { cuts, viewer } = await open(page);
  await page.evaluate(() => {
    function first(event: FocusEvent) {
      const trigger = event.target;
      if (!(trigger instanceof HTMLButtonElement) || trigger.getAttribute("aria-label") !== "暂停方案")
        return;
      document.removeEventListener("focusin", first, true);
      queueMicrotask(() =>
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", {
            code: "ArrowDown",
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    }
    document.addEventListener("focusin", first, true);
  });
  await button(cuts, "预览完整方案").click();
  await expect(button(viewer, "播放方案")).toBeFocused();
  await expect(viewer.getByRole("slider")).toHaveValue("3520000");
  await expect.poll(() => landed(viewer.locator("video"), 0.48)).toBe(true);
  await expect(viewer).toContainText("今晚，站钟忽然开始倒走。");
  await expect(viewer.getByRole("group", { name: "切换剪辑" })).toHaveCount(0);
});

test("换片准备预览时停在原位，换版取消旧请求，准备好后对准新位置", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await example(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    const picture = project.assets.find((asset) => asset.id === "7")!;
    const original = picture.source_path;
    const proxy = URL.createObjectURL(await (await fetch(original)).blob());
    picture.source_path = "/本地/白伞.mov";
    let finish: () => void,
      cancelled = 0,
      listener = 0;
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => ++listener,
        unregisterCallback() {},
        convertFileSrc: (path: string) => (path.startsWith("/预览/") ? proxy : original),
        invoke: async (cmd: string, args: { path?: string; handler?: number }) => {
          if (cmd === "plugin:event|listen") return args.handler;
          if (cmd === "missing_assets") return [];
          if (cmd === "cancel_preview_proxy_cmd") cancelled++;
          if (cmd === "prepare_preview_proxy_cmd")
            return new Promise((resolve) => {
              finish = () => resolve({ source_path: args.path, preview_path: "/预览/白伞.mp4" });
            });
        },
      },
      conversion: {
        finish: () => finish(),
        get cancelled() {
          return cancelled;
        },
        proxy,
      },
    });
    store.getState().loadProject(project, null);
  });
  const { cuts, viewer } = await open(page);
  await cuts.getByRole("button", { name: /^留白版/ }).click();
  await button(cuts, "从左侧方案第 4 镜开始预览").click();
  const video = viewer.locator("video");
  const position = viewer.getByRole("slider");
  const waiting = async () => {
    // Exercise the native proxy callback without depending on which codecs
    // this browser happens to support. Both URLs contain the actual sample.
    await video.dispatchEvent("error");
    await expect(viewer.getByRole("status")).toContainText("正在生成轻量预览");
    await expect(button(viewer, "播放方案")).toBeDisabled();
    await expect(video).not.toHaveAttribute("src");
  };
  await expect.poll(() => playing(video)).toBe(true);
  const frameSize = () => video.evaluate((el) => [el.clientWidth, el.clientHeight]);
  const originalSize = await frameSize();
  await waiting();
  const stopped = await position.inputValue();
  await page.keyboard.press("Space");
  await expect(position).toHaveValue(stopped);
  await page.keyboard.press("b");
  await expect.poll(() => page.evaluate(() => (window as any).conversion.cancelled)).toBe(1);
  await page.evaluate(() => (window as any).conversion.finish());
  await expect(viewer).toContainText("对面站着的，是三年前的我。");
  await expect.poll(() => landed(video, (Number(stopped) - 11040000) / 1e6)).toBe(true);
  await page.keyboard.press("a");
  await expect.poll(() => landed(video, (Number(stopped) - 11040000) / 1e6)).toBe(true);
  await waiting();
  await page.keyboard.press("ArrowRight");
  const next = (Math.round(Number(stopped) / 40000) + 1) * 40000;
  await expect(position).toHaveValue(String(next));
  const proxy = await page.evaluate(() => {
    const task = (window as any).conversion;
    task.finish();
    return task.proxy;
  });
  await expect(video).toHaveAttribute("src", proxy);
  await expect(viewer.getByRole("status")).toHaveText("轻量预览");
  expect(await frameSize()).toEqual(originalSize);
  await expect.poll(() => landed(video, (next - 11040000) / 1e6)).toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(() => playing(video)).toBe(true);
  expect(errors).toEqual([]);
});

test("静帧工程可从配乐起点 A/B 听音，离线图不留旧画面", async ({ page }) => {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    store.getState().saveCut("保留铁轨");
    store.getState().updateBgm("fx-cabin", { muted: true, timeline_start_us: 6000000 });
  });
  const { cuts, viewer } = await open(page);
  const cue = button(cuts, "预览配乐「车厢 · 铁轨」");
  await cue.click();
  await expect
    .poll(() =>
      viewer.getByRole("img", { name: "still1.png" }).evaluate((e: HTMLImageElement) => e.naturalWidth),
    )
    .toBe(836);
  await expect(viewer.locator("video")).toHaveCount(0);
  await expect
    .poll(() =>
      viewer
        .locator("audio")
        .evaluateAll(
          (els: HTMLAudioElement[]) => els.filter((m) => !m.paused && !m.muted && m.volume > 0).length,
        ),
    )
    .toBe(2);
  await page.keyboard.press("k");
  await expect(button(viewer, "播放方案")).toBeVisible();
  const position = viewer.getByRole("slider");
  const start = Number(await position.inputValue());
  expect(start).toBeGreaterThanOrEqual(4000000);
  await page.keyboard.press("b");
  await expect(position).toHaveValue(String(start));
  await expect(viewer.locator("audio[src]")).toHaveCount(1);
  await page.keyboard.press("Period");
  const next = String((Math.round(start / 40000) + 1) * 40000);
  await expect(position).toHaveValue(next);
  await page.keyboard.press("Escape");
  await expect(cue).toBeFocused();
  await button(cuts, "预览右侧配乐「车厢 · 铁轨」").click();
  await expect(button(viewer, "暂停方案")).toBeFocused();
  await page.keyboard.press("k");
  await expect(button(viewer, "播放方案")).toBeVisible();
  expect(Number(await position.inputValue())).toBeGreaterThanOrEqual(6000000);
  await expect(viewer.locator("audio[src]")).toHaveCount(1);
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(store.getState().project);
    const missing = project.assets.find((a) => a.id === "still1");
    missing.source_path = "offline://asset/still1";
    missing.thumbnail_path = null;
    store.getState().loadProject(project, null);
  });
  await expect(cuts).toHaveCount(0);
  await expect(viewer).toHaveCount(0);
  await open(page);
  await cue.click();
  await expect(viewer.getByRole("status")).toContainText("原片离线");
  await expect(viewer.locator("img,video[src]")).toHaveCount(0);
});

test("静帧两版的离线声音按各自入点提示，窄窗不撑动画面，静音即隐藏", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 540 });
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = structuredClone(store.getState().project);
    const asset = p.assets.find((a) => a.id === "cabin");
    asset.source_path = "offline://asset/cabin";
    asset.thumbnail_path = null;
    const ep = p.episodes[0];
    ep.cuts = [
      {
        id: "mix",
        name: "铁轨版",
        created_at: p.created_at,
        scenes: structuredClone(ep.scenes),
        bgm_clips: structuredClone(ep.bgm_clips),
      },
    ];
    ep.bgm_clips.find((c) => c.asset_id === asset.id).muted = true;
    const last = ep.scenes.flatMap((s) => s.shots)[3];
    const voice = {
      ...last.picture_takes[0],
      id: "voice",
      asset_id: asset.id,
      trim_in_us: 0,
      trim_out_us: 1000000,
      volume: 1,
      muted: false,
    };
    last.voice_takes = [voice];
    last.active_voice_id = voice.id;
    store.getState().loadProject(p, null);
  });
  const { cuts, viewer } = await open(page);
  await button(cuts, "预览左侧方案").click();
  await expect(button(viewer, "暂停方案")).toBeFocused();
  const note = viewer.getByRole("status");
  await page.keyboard.press("Home");
  await expect(note).toHaveCount(0);
  const frame = viewer.getByRole("img");
  const height = await frame.evaluate((el) => el.clientHeight);
  await page.keyboard.press("ArrowDown");
  await expect(note).toHaveText("部分声音离线");
  await expect(note).toBeInViewport();
  expect(await note.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await frame.evaluate((el) => el.clientHeight)).toBe(height);
  await button(viewer, "方案静音").click();
  await expect(note).toHaveCount(0);
  await button(viewer, "方案静音").click();
  await expect(note).toHaveText("部分声音离线");
  await page.keyboard.press("b");
  await expect(note).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(note).toHaveText("部分声音离线");
  await page.keyboard.press("a");
  await expect(note).toHaveCount(0);
});
