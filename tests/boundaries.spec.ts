import { test, expect, type Page } from "@playwright/test";

async function desktop(page: Page) {
  await page.addInitScript(() => {
    const handlers = new Map<number, (event: unknown) => void>();
    const events = new Map<number, string>();
    let id = 0;
    const w = window as any;
    w.emitDrop = (x: number, y: number, paths = ["rain.mov"]) => {
      for (const [handler, name] of events)
        if (name === "tauri://drag-drop")
          handlers.get(handler)?.({
            event: name,
            id: handler,
            payload: { paths, position: { x, y } },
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
        if (cmd === "plugin:dialog|save") return "边界.vedia.json";
        if (cmd === "probe_local_files") {
          const bad = (data.paths as string[]).find((path) => /损坏|空文件|empty|corrupt/i.test(path));
          if (bad) throw { code: "invalid_media", message: `无法读取 ${bad}，请检查文件格式、时长（至少 0.1 秒）和 ffprobe。` };
          return data.paths.map((path: string) => ({
            id: path,
            file_name: path.split(/[\\/]/).pop(),
            source_path: path,
            kind: path.endsWith(".wav") ? "audio" : "video",
            duration_us: 3000000,
            has_audio: path.includes("无音轨") ? false : path.endsWith(".wav"),
            width: 320,
            height: 180,
            thumbnail_path: null,
          }));
        }
        if (cmd === "save_project") {
          w.saved = data.project;
          return data.project;
        }
        if (cmd === "missing_assets") return [];
      },
    };
  });
}

test("损坏或空文件导入失败时保留原时间线并提示原因", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  const before = await page.locator("aside:first-child [data-shot-drop]").count();
  const card = page.locator("aside [data-shot-drop]").first();
  const box = (await card.boundingBox())!;
  await page.evaluate(({ x, y }) => (window as any).emitDrop(x + 8, y + 8, ["空文件.mp4"]), box);
  await expect(page.getByText(/无法读取 空文件\.mp4/)).toBeVisible();
  await page.evaluate(({ x, y }) => (window as any).emitDrop(x + 8, y + 8, ["损坏 片段.mov"]), box);
  await expect(page.getByText(/无法读取 损坏 片段\.mov/)).toBeVisible();
  await expect(page.locator("aside:first-child [data-shot-drop]")).toHaveCount(before);
  await expect(page.getByText("抽卡版本池")).toBeVisible();
});

test("中文空格路径和无音轨视频可以进入画面池", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  const card = page.locator("aside [data-shot-drop]").nth(1);
  const box = (await card.boundingBox())!;
  await page.evaluate(
    ({ x, y }) => (window as any).emitDrop(x + 8, y + 8, ["D:/素材 库/镜头 A #1 无音轨.mp4"]),
    box,
  );
  await expect(page.getByText("镜头 2 · 抽卡版本池")).toBeVisible();
  await expect(page.getByText("镜头 A #1 无音轨.mp4")).toBeVisible();
  const asset = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    return useWorkbenchStore.getState().project.assets[0];
  });
  expect(asset.has_audio).toBe(false);
  expect(asset.source_path).toContain("素材 库");
});

test("恢复方案后草稿回滚保持方案与当前剪辑一致", async ({ page }) => {
  await desktop(page);
  await page.goto("/");
  await page.getByRole("button", { name: /^剪辑方案/ }).click();
  const dialog = page.getByRole("dialog", { name: "整集剪辑方案" });
  await dialog.getByLabel("方案名称", { exact: true }).fill("初剪");
  await dialog.getByText("保存当前为方案").click();
  await page.keyboard.press("Escape");
  await page.getByLabel("工程名称").fill("方案回滚");
  await page.getByRole("button", { name: "台词", exact: true }).click();
  await page.locator("aside").last().locator("textarea").nth(1).fill("临时改词");
  const menu = page.getByRole("button", { name: "工程管理" });
  await menu.click();
  await expect(page.getByText(/本次编辑最近备份于/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^剪辑方案/ }).click();
  await dialog.getByText("恢复左侧方案").click();
  await dialog.getByText("确认恢复").click();
  await page.getByRole("button", { name: "台词", exact: true }).click();
  await expect(page.locator("aside").last().locator("textarea").nth(1)).not.toHaveValue("临时改词");
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const open = indexedDB.open("vedia-workbench", 1);
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        const rows = await new Promise<any[]>((resolve, reject) => {
          const tx = db.transaction("recovery", "readonly");
          const req = tx.objectStore("recovery").getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const latest = rows.sort((a, b) => b.timestamp - a.timestamp)[0];
        return latest?.project?.episodes?.[0]?.scenes?.[0]?.shots?.[0]?.dialogue_text ?? "";
      }),
    )
    .toBe("今夜的雨，下得比三年前那晚还要大。");
  await page.reload();
  await menu.click();
  await expect(page.getByText("方案回滚")).toBeVisible();
  await page.getByText("恢复副本").click();
  await expect(page.getByLabel("工程名称")).toHaveValue("方案回滚");
  const restored = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const project = useWorkbenchStore.getState().project;
    return {
      dialogue: project.episodes[0].scenes[0].shots[0].dialogue_text,
      cuts: (project.episodes[0].cuts ?? []).map((cut) => cut.name),
    };
  });
  expect(restored.dialogue).toBe("今夜的雨，下得比三年前那晚还要大。");
  expect(restored.cuts.some((name) => name === "初剪" || name.startsWith("恢复前"))).toBeTruthy();
});
