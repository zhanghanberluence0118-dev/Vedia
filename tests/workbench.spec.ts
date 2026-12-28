import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";

// Exercise the React workbench with real media and an in-memory project.
// Native file dialogs, filesystem checks and encoders live in the desktop build.
async function openEpisode(page: Page) {
  const generate = (input: string, format: string) =>
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      input,
      "-f",
      format,
      "pipe:1",
    ]).toString("base64");
  const video = generate("testsrc2=s=320x180:d=3:r=25", "webm");
  const audio = generate("sine=f=500:d=10:r=16000", "wav");
  await page.goto("/");
  await expect(page.locator("header")).toBeVisible();
  await page.evaluate(
    async ({ video, audio }) => {
      const { useWorkbenchStore: store, assembleEpisode } = await import(
        "/src/store/useWorkbenchStore.ts"
      );
      const url = (data: string, type: string) =>
        URL.createObjectURL(
          new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type }),
        );
      const sound = url(audio, "audio/wav"),
        picture = url(video, "video/webm");
      const asset = (id: string, voice = false) => ({
        id,
        file_name: id,
        kind: voice ? "audio" : "video",
        duration_us: voice ? 10000000 : 3000000,
        source_path: voice ? sound : picture,
        has_audio: voice,
        thumbnail_path: null,
        width: 320,
        height: 180,
      });
      const state = store.getState();
      const shots = assembleEpisode(state.project);
      for (const [i, shot] of shots.entries())
        state.attachAssetsToShot(shot.shot_id, "picture", [
          asset(i + "a.webm"),
          asset(i + "b.webm"),
        ]);
      state.attachAssetsToShot(shots[0].shot_id, "voice", [asset("台词.wav", true)]);
      state.addBgmAssets([asset("配乐.wav", true)]);
    },
    { video, audio },
  );
  await expect(page.locator("video")).toHaveCount(1);
}

test("接戏循环、配乐和配音跟随播放，手动定位结束循环", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("Space");
  await expect
    .poll(() =>
      page
        .locator("audio,video")
        .evaluateAll((nodes) => nodes.filter((el) => el.currentTime > 0 && !el.paused).length),
    )
    .toBe(3);
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("1");
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState().loopRange,
      ),
    )
    .toEqual({ startUs: 2000000, endUs: 7000000 });
  await page.keyboard.press("Home");
  await expect(page.locator("audio")).toHaveCount(2);
  await page.getByTitle("静音/取消静音").click();
  await expect(page.locator("audio")).toHaveCount(1);
});

test("拖边、逐帧裁剪和撤销保持相邻切点", async ({ page }) => {
  await openEpisode(page);
  const length = () =>
    page.evaluate(async () => {
      const { assembleEpisode, useWorkbenchStore } = await import(
        "/src/store/useWorkbenchStore.ts"
      );
      return assembleEpisode(useWorkbenchStore.getState().project)[1].timeline_start_us;
    });
  await page.keyboard.press("Shift+Period");
  await page.keyboard.press("q");
  expect(await length()).toBe(2600000);
  await page.keyboard.press("Control+z");
  expect(await length()).toBe(3000000);
  const box = (await page.getByTitle("拖动裁剪结尾").first().boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x - 68, box.y + 8, { steps: 10 });
  await page.mouse.up();
  expect(await length()).toBe(2000000);
  await page.keyboard.press("Control+z");
  expect(await length()).toBe(3000000);
});

test("导出检查可定位问题，弹窗内快捷键不改剪辑", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "导出 MP4" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("没有画面", { exact: false })).toHaveCount(3);
  await page.keyboard.press("ArrowRight");
  await dialog.getByText("定位镜头").last().click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("镜头 3 · 抽卡版本池")).toBeVisible();
  await page.getByRole("button", { name: "导出 MP4" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("桌面事件模拟：拖到第二镜，重新指定丢失文件，保存后仍保留裁剪", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  const card = page.locator("aside [data-shot-drop]").nth(1);
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  await page.evaluate(({ x, y }) => (window as any).emitDrop(x + 10, y + 10), box);
  await expect(page.getByText("镜头 2 · 抽卡版本池")).toBeVisible();
  await page.keyboard.press("Shift+Period");
  await page.keyboard.press("q");
  await page.getByRole("button", { name: "导出 MP4" }).click();
  await expect(page.getByText("请先处理缺失项")).toBeDisabled();
  await page.getByText("重新指定").click();
  await expect(page.getByText("仍然导出")).toBeEnabled();
  await page.getByText("返回剪辑").click();
  await page.keyboard.press("Control+s");
  await expect
    .poll(() => page.evaluate(() => (window as any).saved?.assets[0]?.source_path))
    .toBe("located.mov");
  const saved = await page.evaluate(() => (window as any).saved);
  expect(saved.episodes[0].scenes[0].shots[1].picture_takes[0]).toMatchObject({
    asset_id: "rain.mov",
    trim_in_us: 400000,
  });
});

test("分屏对照逐帧同步，取消不改版本，选用可撤销", async ({ page }) => {
  await openEpisode(page);
  const compare = page.getByTitle("与当前版本对照 v1");
  await compare.click();
  const dialog = page.getByRole("dialog", { name: "版本对照" });
  const slider = dialog.getByLabel("对照帧");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() =>
      dialog
        .locator("video")
        .evaluateAll((nodes) => nodes.every((el) => Math.abs(el.currentTime - 0.04) < 0.001)),
    )
    .toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(compare).toBeVisible();
  await compare.click();
  await dialog.getByText("选用 v1").click();
  await expect(page.getByTitle("与当前版本对照 v2")).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(compare).toBeVisible();
});

const soakSeconds = Number(process.env.VEDIA_SOAK_SECONDS);
test("长时间接戏播放与切换版本", async ({ page }) => {
  test.skip(
    !Number.isFinite(soakSeconds) || soakSeconds < 10,
    "设置 VEDIA_SOAK_SECONDS 启用耐久测试",
  );
  test.setTimeout((soakSeconds + 60) * 1000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await openEpisode(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("2");
  const stats = await page.evaluate(async (seconds) => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const start = performance.now();
    let last = -1,
      wraps = 0,
      stalled = 0,
      samples = 0,
      drift = 0,
      changes = 0;
    const result = () => ({
      wraps,
      stalled,
      samples,
      drift,
      changes,
      history: store.getState().undoStack.length,
      media: document.querySelectorAll("audio,video").length,
    });
    while (performance.now() - start < seconds * 1000) {
      await new Promise((r) => setTimeout(r, 250));
      const s = store.getState();
      const shot = s.project.episodes[0].scenes[0].shots[1];
      if (!s.isPlaying || !s.loopRange) throw Error("接戏播放意外中断");
      if (s.playheadUs < last) wraps++;
      if (s.playheadUs === last) stalled++;
      last = s.playheadUs;
      const video = document.querySelector("video")!;
      if (video.error) throw Error(video.error.message);
      const pos = (last % 3000000) / 1e6;
      if (pos > 0.35 && pos < 2.8) {
        samples++;
        if (Math.abs(video.currentTime - pos) > 0.2 || video.paused) drift++;
      }
      if (performance.now() - start > (changes + 1) * 17000) {
        s.activateTake(shot.id, "picture", shot.picture_takes[changes % 2].id);
        changes++;
        if (changes % 10 === 0) console.log(JSON.stringify(result()));
      }
    }
    return result();
  }, soakSeconds);
  console.log(stats);
  expect(errors).toEqual([]);
  expect(stats.history).toBeLessThanOrEqual(40);
  expect(stats.media).toBeLessThanOrEqual(3);
  expect(stats.wraps).toBeGreaterThan(0);
  expect(stats.stalled).toBeLessThan(stats.samples * 0.02);
  expect(stats.drift).toBeLessThan(stats.samples * 0.05);
});

test("快速定位、重命名、备注和镜头副本", async ({ page }) => {
  await openEpisode(page);
  const cards = page.locator("aside:first-child [data-shot-drop]");
  await page.keyboard.press("Control+f");
  const search = page.getByLabel("查找分镜");
  await expect(search).toBeFocused();
  await search.fill("迟到");
  await expect(cards).toHaveCount(1);
  await search.press("Enter");
  await page.getByText("显示全部", { exact: true }).click();
  await page.getByLabel("编辑 v1 备注").click();
  await page.getByLabel("版本备注").fill("眼神连贯");
  await page.getByText("保存备注").click();
  await search.fill("眼神连贯");
  await expect(cards).toHaveCount(1);
  await cards.getByTitle("复制镜头及版本").click();
  await expect(cards).toHaveCount(2);
  await page.getByLabel("编辑 v1 备注").click();
  await page.getByLabel("版本备注").fill("新版本");
  await page.getByText("保存备注").click();
  await expect(cards).toHaveCount(1);
  await page.keyboard.press("Control+z");
  await expect(cards).toHaveCount(2);
  await page.getByTitle("重命名场次").click();
  await page.getByLabel("重命名场次").fill("雨夜重遇");
  await page.getByLabel("重命名场次").press("Enter");
  await expect(page.getByTitle("重命名场次")).toHaveText("雨夜重遇");
  await search.press("Escape");
  await page.getByLabel("筛选镜头").selectOption("voice");
  await expect(cards).toHaveCount(3);
});

test("连续输入整段撤销，模态分镜导入不泄漏快捷键", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "台词", exact: true }).click();
  const title = page.locator("aside").last().locator("input").first();
  await title.pressSequentially("abcdefghijklmnopqrstuvwxyz");
  await page.getByTitle("撤销 (Cmd+Z)").click();
  await expect(title).toHaveValue("镜头 1");
  await page.getByText("批量导分镜").click();
  await page.keyboard.press("Control+f");
  await expect(page.getByLabel("查找分镜")).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("配乐对齐镜头、裁剪、试听、撤销", async ({ page }) => {
  await openEpisode(page);
  await page.getByTitle("配乐定位与裁剪").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("对齐镜头").selectOption("3");
  await dialog.getByLabel("素材入点").fill("2");
  await dialog.getByLabel("素材出点").fill("1");
  await expect(dialog.getByText("应用裁剪")).toBeDisabled();
  await dialog.getByLabel("素材出点").fill("4.5");
  await expect(dialog).toContainText("00:03.000 – 00:05.500");
  await dialog.getByText("试听 / 暂停").click();
  await expect
    .poll(() => dialog.locator("audio").evaluate((el) => el.currentTime))
    .toBeGreaterThan(2);
  await dialog.getByText("应用裁剪").click();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() =>
      page
        .locator("audio")
        .first()
        .evaluate((el) => el.currentTime),
    )
    .toBeCloseTo(2);
  await page.keyboard.press("Control+z");
  await page.getByTitle("配乐定位与裁剪").click();
  await expect(dialog.getByLabel("本集起点")).toHaveValue("0");
  await expect(dialog.getByLabel("素材出点")).toHaveValue("10");
});

async function desktop(page: Page) {
  await page.addInitScript(() => {
    const handlers = new Map<number, (event: unknown) => void>();
    const events = new Map<number, string>();
    let id = 0;
    const w = window as any;
    w.emitDrop = (x: number, y: number) => {
      for (const [handler, name] of events)
        if (name === "tauri://drag-drop")
          handlers.get(handler)?.({
            event: name,
            id: handler,
            payload: { paths: ["rain.mov"], position: { x, y } },
          });
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(fn: (event: unknown) => void) {
        handlers.set(++id, fn);
        return id;
      },
      unregisterCallback(key: number) {
        handlers.delete(key);
      },
      convertFileSrc: () => "",
      invoke: async (cmd: string, data: any) => {
        if (cmd === "plugin:event|listen") {
          events.set(data.handler, data.event);
          return data.handler;
        }
        if (cmd === "plugin:event|unlisten") {
          events.delete(data.eventId);
          return;
        }
        if (cmd === "plugin:dialog|open") return "located.mov";
        if (cmd === "plugin:dialog|save") {
          w.dialogs = (w.dialogs ?? 0) + 1;
          return "rain.vedia.json";
        }
        if (cmd === "probe_local_files")
          return data.paths.map((path: string) => ({
            id: path,
            file_name: path,
            source_path: path,
            kind: "video",
            duration_us: 3000000,
            has_audio: false,
            width: 320,
            height: 180,
            thumbnail_path: null,
          }));
        if (cmd === "missing_assets")
          return data.project.assets
            .filter((a: any) => a.source_path === "rain.mov")
            .map((a: any) => a.id);
        if (cmd === "export_mp4_cmd") {
          if (w.cancelled) {
            return { encoder_used: "test", output_path: "成片.mp4", srt_path: "成片 (1).srt" };
          }
          return new Promise((_, reject) => {
            w.renderId = data.jobId;
            w.stopRender = reject;
            data.progress.onmessage(42);
          });
        }
        if (cmd === "cancel_export") {
          if (!data.jobId || data.jobId !== w.renderId) throw Error("任务不匹配");
          w.cancelled = true;
          w.stopRender({ code: "cancelled", message: "已取消导出，原文件未更改。" });
          return;
        }
        if (cmd === "export_document_cmd") {
          w.documentKind = data.kind;
          return "补镜清单.csv";
        }
        if (cmd === "save_project") {
          w.saved = data.project;
          return data.project;
        }
      },
    };
  });
}

test("意外重载后恢复草稿，保存后清理，另存为重新选址", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  const menu = page.getByRole("button", { name: "工程管理" });
  await menu.click();
  await page.getByRole("button", { name: "新建空白工程" }).click();
  await expect(page.locator("aside:first-child [data-shot-drop]")).toHaveCount(1);
  await page.getByLabel("工程名称").fill("未保存的雨夜");
  await menu.click();
  await expect(page.getByText(/本次编辑最近备份于/)).toBeVisible();
  await page.reload();
  await menu.click();
  await expect(page.getByText("未保存的雨夜")).toBeVisible();
  await page.getByText("恢复副本").click();
  await expect(page.getByLabel("工程名称")).toHaveValue("未保存的雨夜");
  await expect(page.getByTitle("尚未保存")).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.getByTitle("尚未保存")).toHaveCount(0);
  await page.keyboard.press("Control+s");
  await page.keyboard.press("Control+Shift+s");
  await expect.poll(() => page.evaluate(() => (window as any).dialogs)).toBe(2);
  await page.reload();
  await menu.click();
  await expect(page.getByText("没有其他待恢复的草稿")).toBeVisible();
  await expect(page.getByText("恢复副本")).toHaveCount(0);
});

test("撤销到干净状态后不残留恢复项", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  await page.getByLabel("工程名称").fill("改动");
  const menu = page.getByRole("button", { name: "工程管理" });
  await menu.click();
  await expect(page.getByText(/本次编辑最近备份于/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByTitle("撤销 (Cmd+Z)").click();
  await menu.click();
  await expect(page.getByText(/本次编辑最近备份于/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名 AI 短剧");
  await menu.click();
  await expect(page.getByText("恢复副本")).toHaveCount(0);
});

test("桌面事件模拟：取消编码后可以重新导出并显示实际字幕路径", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  const start = async () => {
    await page.getByRole("button", { name: "导出 MP4" }).click();
    await page.getByText("仍然导出").click();
  };
  await start();
  const progress = page.getByRole("dialog", { name: "导出进度" });
  await expect(progress.getByRole("progressbar")).toHaveAttribute("value", "42");
  await page.keyboard.press("Escape");
  await expect(progress).toBeVisible();
  await progress.getByText("取消导出").click();
  await expect(progress).toHaveCount(0);
  await expect(page.getByText("已取消导出，原文件未更改。")).toBeVisible();
  await start();
  await expect(page.getByText(/MP4 导出成功/)).toContainText("成片 (1).srt");
});

async function markHere(page: Page, message: string) {
  await page.keyboard.press("n");
  const editor = page.getByRole("dialog", { name: "审片批注" });
  await editor.getByRole("button", { name: "人物" }).click();
  await editor.getByLabel("问题描述").fill(message);
  await editor.getByLabel("加入补镜清单").check();
  await editor.getByText("保存批注").click();
  await expect(editor).toHaveCount(0);
}

test("批注跟随镜头重排与裁剪，换版本后可复核、撤销、解决", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+Period");
  await markHere(page, "耳环不一致");
  const panel = page.getByLabel("导演审片");
  const mark = panel.getByTitle("定位到批注");
  await expect(mark).toContainText("00:03.400");
  await page.getByTitle("上移镜头").nth(1).click();
  await expect(mark).toContainText("00:00.400");
  await page.keyboard.press("Period");
  await page.keyboard.press("q");
  await expect(mark).toContainText("00:00.360");
  await page.getByLabel("定位批注 耳环不一致").click();
  await page.keyboard.press("Shift+Period");
  await page.keyboard.press("q");
  await expect(panel).toContainText("原位置已裁掉");
  await page.keyboard.press("Control+z");
  await expect(mark).toContainText("00:00.360");
  await page.keyboard.press("1");
  await expect(panel).toContainText("画面已更换");
  await mark.click();
  await panel.getByText("重新绑定到本镜播放头").click();
  await expect(panel).not.toContainText("画面已更换");
  await panel.getByRole("button", { name: "解决", exact: true }).click();
  await expect(page.getByLabel("定位批注 耳环不一致")).toHaveCount(0);
  await expect(panel.getByText(/导出补镜清单/)).toBeDisabled();
  await panel.getByLabel("筛选批注").selectOption("已解决");
  await panel.getByText("重新打开").click();
  await panel.getByLabel("筛选批注").selectOption("待补镜");
  await expect(mark).toContainText("耳环不一致");
  await panel.getByTitle("删除批注").click();
  await panel.getByText("确认删除批注").click();
  await expect(mark).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(mark).toContainText("耳环不一致");
});

test("接戏播放时按 N 标记实际播放镜头，编辑取消不改记录", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("1");
  await markHere(page, "接戏处需要重做");
  const panel = page.getByLabel("导演审片");
  await expect(panel.getByTitle("定位到批注")).toContainText("镜头 1");
  await panel.getByTitle("编辑批注").click();
  await page.getByLabel("问题描述").fill("放弃修改");
  await page.keyboard.press("Escape");
  await expect(panel).toContainText("接戏处需要重做");
  await page.getByTitle("新建一集").click();
  await expect(panel).not.toContainText("接戏处需要重做");
});

test("桌面事件模拟：审片记录随工程保存，补镜清单走独立 CSV 导出", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  await expect(page.getByTitle("在播放头添加批注 (N)")).toBeVisible();
  await markHere(page, "镜头一补拍");
  await page.keyboard.press("Control+s");
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as any).saved?.episodes[0].scenes[0].shots[0].review_marks?.[0].text,
      ),
    )
    .toBe("镜头一补拍");
  await page.getByText(/导出补镜清单/).click();
  await expect.poll(() => page.evaluate(() => (window as any).documentKind)).toBe("retakes");
  await expect(page.getByText(/已导出补镜清单到/)).toContainText("补镜清单.csv");
});

test("出片检查直达未解决批注，独立回放在片头正确循环", async ({ page }) => {
  await page.goto("/");
  await page.getByText("接戏连播 ±1s").click();
  await page.keyboard.press("Shift+Period");
  await markHere(page, "检查片头");
  await page.getByText("返回选片").click();
  await page.keyboard.press("End");
  await page.getByRole("button", { name: "导出 MP4" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("1 条未解决批注 · 1 条待补镜");
  await expect(dialog.getByText("仍然导出")).toBeEnabled();
  await dialog.getByText("查看批注").click();
  const panel = page.getByLabel("导演审片");
  const status = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      const { playheadUs, isPlaying, loopRange } = useWorkbenchStore.getState();
      return { playheadUs, isPlaying, loopRange };
    });
  expect((await status()).playheadUs).toBe(400000);
  await panel.getByText("回放").click();
  expect((await status()).loopRange).toMatchObject({ startUs: 0, endUs: 1400000 });
  await page.waitForTimeout(1750);
  const playing = await status();
  expect(playing.isPlaying).toBe(true);
  expect(playing.playheadUs).toBeLessThan(1400000);
  await panel.getByText("停止").click();
  expect(await status()).toEqual({ playheadUs: 400000, isPlaying: false, loopRange: null });
  await panel.getByRole("button", { name: "解决", exact: true }).click();
  await page.getByRole("button", { name: "导出 MP4" }).click();
  await expect(dialog.getByText("仍然导出")).toBeEnabled();
  await expect(dialog.getByText("查看批注")).toHaveCount(0);
});

async function openCuts(page: Page) {
  await page.getByRole("button", { name: /^剪辑方案/ }).click();
  const dialog = page.getByRole("dialog", { name: "整集剪辑方案" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function saveCut(page: Page, name: string) {
  const dialog = page.getByRole("dialog", { name: "整集剪辑方案" });
  await dialog.getByLabel("方案名称", { exact: true }).fill(name);
  await dialog.getByText("保存当前为方案").click();
  await expect(dialog.getByText("与当前一致")).toBeDisabled();
}

test("整集方案：对比两份剪辑与当前，恢复自动留档且可撤销", async ({ page }) => {
  await openEpisode(page);
  const dialog = await openCuts(page);
  await saveCut(page, "初剪");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+Period");
  await page.keyboard.press("q");
  await page.getByTitle("静音/取消静音").click();
  await openCuts(page);
  await expect(dialog).toContainText("画面裁剪");
  await expect(dialog).toContainText("00:08.600");
  await expect(dialog).toContainText("静音");
  await saveCut(page, "配乐静音版");
  await dialog.getByLabel("对比目标").selectOption({ label: "初剪" });
  await expect(dialog).toContainText("画面裁剪");
  await expect(dialog.getByText("定位镜头")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTitle("复制镜头及版本").first().click();
  await openCuts(page);
  await expect(dialog.getByText("新增 1")).toBeVisible();
  await expect(dialog.getByText("修改 0")).toBeVisible();
  await dialog.getByText("定位镜头").click();
  await expect(page.getByText(/副本 · 抽卡版本池/)).toBeVisible();
  await openCuts(page);
  await dialog.getByRole("button", { name: /^初剪/ }).click();
  await dialog.getByText("恢复左侧方案").click();
  await dialog.getByText("确认恢复").click();
  await expect(dialog).toHaveCount(0);
  const count = page.locator("aside:first-child [data-shot-drop]");
  await expect(count).toHaveCount(3);
  await expect(page.getByText("剪辑方案 3")).toBeVisible();
  await page.keyboard.press("Control+z");
  await expect(count).toHaveCount(4);
  await expect(page.getByText("剪辑方案 2")).toBeVisible();
  await page.keyboard.press("Control+Shift+z");
  await openCuts(page);
  await expect(dialog.getByRole("button", { name: /^恢复前/ })).toBeVisible();
  await dialog.getByText("恢复左侧方案").click();
  await dialog.getByText("确认恢复").click();
  await expect(count).toHaveCount(4);
  await expect(page.getByText("剪辑方案 3")).toBeVisible();
});

test("整集方案：命名防重、跨集隔离、删除与撤销", async ({ page }) => {
  await page.goto("/");
  const dialog = await openCuts(page);
  await saveCut(page, "原版");
  await dialog.getByLabel("方案名称").fill(" 原版 ");
  await expect(dialog.getByText("保存当前为方案")).toBeDisabled();
  await dialog.getByText("重命名").click();
  await dialog.getByLabel("新的方案名称").fill("对白版");
  await dialog.getByText("保存名称").click();
  await page.keyboard.press("Escape");
  await page.getByTitle("新建一集").click();
  await expect(page.getByText("剪辑方案 0")).toBeVisible();
  await page.getByRole("button", { name: "第 1 集", exact: true }).first().click();
  await openCuts(page);
  await expect(dialog.getByRole("button", { name: /^对白版/ })).toBeVisible();
  await dialog.getByTitle("删除方案").click();
  await dialog.getByText("确认删除方案").click();
  await expect(dialog).toContainText("本集方案 · 0");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await expect(page.getByText("剪辑方案 1")).toBeVisible();
});

test("JKL 穿梭、缩放和括号键切换候选", async ({ page }) => {
  await openEpisode(page);
  await page.keyboard.press("l");
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState().shuttleRate,
      ),
    )
    .toBe(1);
  await page.keyboard.press("l");
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState().shuttleRate,
      ),
    )
    .toBe(2);
  await page.keyboard.press("k");
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState().isPlaying,
      ),
    )
    .toBeFalsy();
  await page.keyboard.press("j");
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState().shuttleRate,
      ),
    )
    .toBe(-1);
  await page.keyboard.press("k");
  const zoom = () =>
    page.evaluate(
      async () =>
        (await import("/src/store/useWorkbenchStore.ts")).useWorkbenchStore.getState().timelineZoom,
    );
  const before = await zoom();
  await page.keyboard.press("=");
  expect(await zoom()).toBeGreaterThan(before);
  await page.keyboard.press("]");
  await expect(page.getByText("镜头 1 · 抽卡版本池")).toBeVisible();
  await page.keyboard.press("c");
  await expect(page.getByRole("dialog", { name: "版本对照" })).toBeVisible();
  await page.keyboard.press("Period");
  await page.keyboard.press("Escape");
});

test("无法解码的画面给出诊断，不留下黑屏监视器", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } = await import(
      "/src/store/useWorkbenchStore.ts"
    );
    const broken = URL.createObjectURL(new Blob(["not-a-video"], { type: "video/mp4" }));
    const state = store.getState();
    const shot = assembleEpisode(state.project)[0];
    state.attachAssetsToShot(shot.shot_id, "picture", [
      {
        id: "broken.mp4",
        file_name: "broken.mp4",
        kind: "video",
        duration_us: 3000000,
        source_path: broken,
        has_audio: false,
        thumbnail_path: null,
        width: 320,
        height: 180,
      },
    ]);
  });
  await expect(page.getByText(/无法被系统预览直接解码|浏览器预览无法转码/)).toBeVisible();
  await expect(page.getByRole("button", { name: "生成轻量预览" })).toBeVisible();
});

test("对齐配音时长、本集台词和 SRT 导入", async ({ page }) => {
  await openEpisode(page);
  await page.getByRole("button", { name: "对齐时长" }).click();
  const align = page.getByRole("dialog", { name: "音画时长对齐" });
  await align.getByLabel("配音裁到画面").check();
  await align.getByText(/应用/).click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
        const shot = useWorkbenchStore.getState().project.episodes[0].scenes[0].shots[0];
        const voice = shot.voice_takes.find((t) => t.id === shot.active_voice_id);
        return voice?.trim_out_us;
      }),
    )
    .toBe(3000000);
  await page.getByRole("button", { name: "本集台词" }).click();
  const script = page.getByRole("dialog", { name: "本集台词" });
  await script.getByLabel("镜头 1 台词").fill("改过的开场白");
  await script.getByLabel("镜头 1 台词").blur();
  await script.getByLabel("选择 SRT 文件").setInputFiles({
    name: "episode.srt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "1\n00:00:00,000 --> 00:00:03,000\n导入的第一句\n\n2\n00:00:03,000 --> 00:00:06,000\n导入的第二句\n\n3\n00:00:06,000 --> 00:00:09,000\n导入的第三句\n",
    ),
  });
  await expect(script.getByLabel("镜头 2 台词")).toHaveValue("导入的第二句");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "导入的第一句" })).toBeVisible();
});

test("快捷键一览和最近工程可记住", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  await page.getByTitle("快捷键一览 (?)").click();
  await expect(page.getByRole("dialog", { name: "快捷键一览" })).toContainText("J / K / L");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+Slash");
  await expect(page.getByRole("dialog", { name: "快捷键一览" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: "工程管理" }).click();
  await expect(page.getByText("最近工程")).toBeVisible();
  await expect(page.getByRole("button", { name: /未命名 AI 短剧 rain.vedia.json/ })).toBeVisible();
});

test("整集方案：补镜记录与版本独立保存，重新指定素材检查旧方案长度", async ({ page }) => {
  await openEpisode(page);
  await markHere(page, "补拍雨夜");
  await openCuts(page);
  await saveCut(page, "待补拍");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "解决", exact: true }).click();
  const result = await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const { requiredSourceLength } = await import("/src/lib/review.ts");
    const state = store.getState();
    const shot = state.project.episodes[0].scenes[0].shots[0];
    const take = shot.picture_takes[1];
    state.updateTake(shot.id, "picture", take.id, { trim_out_us: 1200000 });
    state.activateTake(shot.id, "picture", shot.picture_takes[0].id);
    const current = store.getState().project;
    return requiredSourceLength(current, take.asset_id);
  });
  expect(result).toBe(3000000);
  const dialog = await openCuts(page);
  await expect(dialog).toContainText("审片批注变化");
  await expect(dialog).toContainText("画面 v2 → v1");
  await expect(dialog).toContainText("0b.webm");
  await expect(dialog).toContainText("0a.webm");
  await dialog.getByText("恢复左侧方案").click();
  await dialog.getByText("确认恢复").click();
  await expect(page.getByLabel("导演审片")).toContainText("补拍雨夜");
});

test("安全框、字幕预设和转场可编辑并反映到预览", async ({ page }) => {
  await openEpisode(page);
  await page.getByRole("checkbox", { name: "安全框" }).check();
  await expect(page.getByTestId("safe-frame-overlay")).toHaveAttribute("data-mode", "9:16");
  await expect(page.getByTestId("safe-frame-overlay").locator("[data-guide=caption]")).toBeVisible();
  await expect(page.getByTestId("safe-frame-overlay").locator("[data-guide=social]")).toBeVisible();
  await page.getByLabel("安全框模式").selectOption("16:9");
  await expect(page.getByTestId("safe-frame-overlay")).toHaveAttribute("data-mode", "16:9");
  await expect(page.getByTestId("safe-frame-overlay").locator("[data-guide=title]")).toBeVisible();
  await page.getByLabel("字幕样式预设").selectOption("short_drama");
  await expect(page.getByTestId("subtitle-preview")).toBeVisible();
  await page.getByLabel("字幕位置").selectOption("top");
  await page.getByLabel("镜头转场").selectOption("crossfade");
  await expect(page.getByTestId("transition-marker")).toHaveText("叠化");
  const shortened = await page.evaluate(async () => {
    const { assembleEpisode, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const shots = assembleEpisode(useWorkbenchStore.getState().project);
    return shots[1].timeline_start_us;
  });
  expect(shortened).toBe(2500000);
  await page.getByLabel("转场时长").fill("9");
  const clamped = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    return useWorkbenchStore.getState().project.episodes[0].scenes[0].shots[0].transition_out;
  });
  expect(clamped.duration_us).toBe(2900000);
  await page.evaluate(async () => {
    const { assembleEpisode, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const shots = assembleEpisode(useWorkbenchStore.getState().project);
    if (shots[1].timeline_start_us >= 3000000) throw new Error("过长转场未被夹紧");
  });
  await page.getByLabel("镜头转场").selectOption("fade_black");
  await page.getByLabel("转场时长").fill("0.4");
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().setPlayheadUs(2_800_000);
  });
  await expect(page.getByTestId("fade-black-overlay")).toBeVisible();
});

test("旧版 v2 工程缺省字段可装配，SRT 导入保持纯文本时间轴", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { assembleEpisode, normalizeProject } = await import("/src/store/useWorkbenchStore.ts");
    const { parseSrt, applySrtToShots } = await import("/src/lib/subtitles.ts");
    const { safeFrameGuides } = await import("/src/lib/safeFrame.ts");
    const project = normalizeProject({
      schema_version: 2,
      id: "p",
      name: "旧工程",
      created_at: "",
      updated_at: "",
      settings: { width: 1080, height: 1920, aspect: "9:16", fps: "25/1", audio_sample_rate: 48000 },
      assets: [],
      episodes: [
        {
          id: "e",
          number: 1,
          title: "第 1 集",
          bgm_clips: [],
          scenes: [
            {
              id: "s",
              number: 1,
              title: "场",
              shots: [
                {
                  id: "a",
                  number: 1,
                  title: "镜头 1",
                  picture_description: "",
                  dialogue_text: "",
                  picture_takes: [],
                  active_picture_id: null,
                  voice_takes: [],
                  active_voice_id: null,
                  subtitle_enabled: true,
                  fallback_duration_us: 2000000,
                },
                {
                  id: "b",
                  number: 2,
                  title: "镜头 2",
                  picture_description: "",
                  dialogue_text: "",
                  picture_takes: [],
                  active_picture_id: null,
                  voice_takes: [],
                  active_voice_id: null,
                  subtitle_enabled: true,
                  fallback_duration_us: 2000000,
                },
              ],
            },
          ],
        },
      ],
      active_episode_id: "e",
    });
    const shots = assembleEpisode(project);
    const cues = parseSrt("1\n00:00:00,000 --> 00:00:02,000\n开场\n\n2\n00:00:02,000 --> 00:00:04,000\n下一镜\n");
    return {
      burn: project.settings.burn_subtitles,
      start: shots[1].timeline_start_us,
      assigned: [...applySrtToShots(shots, cues).entries()],
      vertical: safeFrameGuides("9:16").map((guide) => guide.id),
    };
  });
  expect(result.burn).toBeFalsy();
  expect(result.start).toBe(2000000);
  expect(result.assigned).toEqual([
    ["a", "开场"],
    ["b", "下一镜"],
  ]);
  expect(result.vertical).toEqual(["action", "title", "caption", "social"]);
});

test("旧版 v2 工程补齐混音默认值，响度闪避和静音独奏可持久化", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(useWorkbenchStore.getState().project);
    for (const episode of project.episodes) delete (episode as { audio_mix?: unknown }).audio_mix;
    useWorkbenchStore.getState().loadProject(project, null);
  });
  const mix = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      return useWorkbenchStore.getState().project.episodes[0].audio_mix;
    });
  expect(await mix()).toMatchObject({
    voice_loudness_enabled: false,
    voice_loudness_target_lufs: -16,
    bgm_ducking_enabled: false,
    bgm_ducking_db: -12,
    voice: { muted: false, solo: false },
  });
  await page.getByLabel("响度均衡").check();
  await page.getByLabel("目标响度").selectOption("-14");
  await page.getByLabel("配乐闪避").check();
  await page.getByLabel("闪避幅度").fill("-9");
  await page.getByRole("button", { name: "配音静音" }).click();
  await page.getByRole("button", { name: "配乐独奏" }).click();
  expect(await mix()).toMatchObject({
    voice_loudness_enabled: true,
    voice_loudness_target_lufs: -14,
    bgm_ducking_enabled: true,
    bgm_ducking_db: -9,
    voice: { muted: true, solo: false },
    bgm: { muted: false, solo: true },
  });
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const saved = structuredClone(useWorkbenchStore.getState().project);
    useWorkbenchStore.getState().loadProject(saved, "mix.vedia.json");
  });
  expect(await mix()).toMatchObject({
    voice_loudness_enabled: true,
    bgm_ducking_db: -9,
    bgm: { solo: true },
  });
});

test("独奏与闪避改变预览音量，波形随缩放重绘", async ({ page }) => {
  await openEpisode(page);
  await expect(page.locator("canvas")).toHaveCount(2);
  const zoom = page.getByLabel("缩放");
  await zoom.fill("160");
  await expect
    .poll(() => page.locator("canvas").evaluateAll((nodes) => nodes.map((n) => n.clientWidth)))
    .toEqual(expect.arrayContaining([expect.any(Number)]));
  await page.keyboard.press("Home");
  await page.keyboard.press("Space");
  await expect
    .poll(() =>
      page.locator("audio").evaluateAll((nodes) => nodes.map((el) => Number(el.volume.toFixed(3)))),
    )
    .toEqual(expect.arrayContaining([1, 0.25]));
  await page.keyboard.press("Space");
  await page.keyboard.press("Home");
  await page.getByLabel("配乐闪避").check();
  await expect
    .poll(async () => {
      const volumes = await page
        .locator("audio")
        .evaluateAll((nodes) => nodes.map((el) => el.volume));
      return Math.min(...volumes);
    })
    .toBeLessThan(0.2);
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "配音独奏" }).click();
  await expect(page.locator("audio")).toHaveCount(1);
  await page.getByRole("button", { name: "配音静音" }).click();
  await expect(page.locator("audio")).toHaveCount(0);
});
