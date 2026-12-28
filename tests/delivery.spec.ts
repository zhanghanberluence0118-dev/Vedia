import { test, expect, type Page } from "@playwright/test";

async function markAtPlayhead(page: Page, text: string) {
  await page.keyboard.press("m");
  const editor = page.getByRole("dialog", { name: "时间码批注" });
  await editor.getByLabel("修改意见").fill(text);
  await editor.getByText("保存标记").click();
  await expect(editor).toHaveCount(0);
}

test("导出预设展示预估，并在缺失素材时拦截", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "导出 MP4" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("抖音 / 小红书 / 快手")).toBeVisible();
  await expect(dialog.getByText("B站 / YouTube")).toBeVisible();
  await expect(dialog.getByText("轻量审片")).toBeVisible();
  await expect(dialog.getByLabel("导出预估")).toContainText("预估时长");
  await expect(dialog.getByLabel("导出预估")).toContainText("码率");
  await expect(dialog.getByLabel("导出预估")).toContainText("输出体积");
  await dialog.getByText("轻量审片").click();
  await expect(dialog.getByLabel("导出预估")).toContainText("720×1280");
  await page.keyboard.press("Escape");

  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    const shot = state.project.episodes[0].scenes[0].shots[0];
    state.attachAssetsToShot(shot.id, "picture", [
      {
        id: "missing-clip",
        file_name: "丢失镜头.mp4",
        kind: "video",
        duration_us: 3000000,
        source_path: "/definitely-missing/丢失镜头.mp4",
        has_audio: false,
        thumbnail_path: null,
        width: 320,
        height: 180,
      },
    ]);
  });
  await page.getByRole("button", { name: "导出 MP4" }).click();
  await expect(page.getByText("缺失素材")).toBeVisible();
  await expect(page.getByText("画面文件缺失 · 丢失镜头.mp4")).toBeVisible();
  await expect(page.getByText("请先处理缺失项")).toBeDisabled();
});

test("FFmpeg 进度行可解析为帧级百分比", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { parseFfmpegProgressLine, progressPercent } = await import("/src/lib/presets.ts");
    const frame = parseFfmpegProgressLine("frame=30");
    const time = parseFfmpegProgressLine("out_time_us=1500000");
    const stamp = parseFfmpegProgressLine("out_time=00:00:01.500000");
    return {
      frame: progressPercent(frame!, 3000000, 60),
      time: progressPercent(time!, 3000000),
      stamp: progressPercent(stamp!, 3000000),
      na: parseFfmpegProgressLine("out_time_us=N/A"),
    };
  });
  expect(result).toEqual({ frame: 50, time: 50, stamp: 50, na: null });
});

test("M 键添加时间码批注，输入框聚焦时不误触发，可切换状态、跳转并导出", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("工程名称").click();
  await page.keyboard.press("m");
  await expect(page.getByRole("dialog", { name: "时间码批注" })).toHaveCount(0);
  await page.getByText("粗剪时间线").click();
  await page.keyboard.press("ArrowRight");
  await markAtPlayhead(page, "片头字幕挡脸");
  const panel = page.getByLabel("导演审片");
  await expect(panel.getByLabel("时间码标记")).toContainText("片头字幕挡脸");
  await expect(panel.getByLabel("时间码标记")).toContainText("待改");
  await expect(page.getByLabel("定位标记 片头字幕挡脸")).toBeVisible();
  await page.keyboard.press("Home");
  await panel.getByTitle("定位到标记").click();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
        const state = useWorkbenchStore.getState();
        return { playheadUs: state.playheadUs, selectedShotId: state.selectedShotId };
      }),
    )
    .toEqual({
      playheadUs: 3000000,
      selectedShotId: await page.evaluate(async () => {
        const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
        return useWorkbenchStore.getState().project.episodes[0].scenes[0].shots[1].id;
      }),
    });
  await panel.getByText("标为已解决").click();
  await expect(panel.getByLabel("时间码标记")).toContainText("已解决");
  await panel.getByText("编辑", { exact: true }).click();
  await page.getByLabel("修改意见").fill("片头字幕已避开");
  await page.getByText("保存标记").click();
  await expect(panel.getByLabel("时间码标记")).toContainText("片头字幕已避开");

  const downloadMd = page.waitForEvent("download");
  await panel.getByText("导出 MD").click();
  expect((await downloadMd).suggestedFilename()).toContain(".md");
  const downloadJson = page.waitForEvent("download");
  await panel.getByText("导出 JSON").click();
  expect((await downloadJson).suggestedFilename()).toContain(".json");

  await panel.getByText("删除标记").click();
  await expect(panel.getByLabel("时间码标记")).not.toContainText("片头字幕已避开");
});

test("旧版 v2 工程缺少 markers 与导出预设字段仍可加载", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const project = structuredClone(useWorkbenchStore.getState().project);
    delete (project.settings as { export_preset?: string }).export_preset;
    for (const episode of project.episodes) delete episode.markers;
    useWorkbenchStore.getState().loadProject(project, null);
  });
  await expect(page.getByLabel("工程名称")).toHaveValue("未命名 AI 短剧");
  await page.keyboard.press("m");
  await expect(page.getByRole("dialog", { name: "时间码批注" })).toBeVisible();
});

test("自动快照节流、最多保留 5 份，并可恢复与清理", async ({ page }) => {
  await page.goto("/");
  const menu = page.getByRole("button", { name: "工程管理" });
  await page.getByLabel("工程名称").fill("快照工程");
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const { listProjectSnapshots } = await import("/src/lib/snapshots.ts");
          const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
          return (await listProjectSnapshots(useWorkbenchStore.getState().project.id)).length;
        }),
      { timeout: 6000 },
    )
    .toBeGreaterThan(0);

  await page.evaluate(async () => {
    const { writeProjectSnapshot } = await import("/src/lib/snapshots.ts");
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    for (let i = 0; i < 6; i++) {
      useWorkbenchStore.getState().updateProjectMeta({ name: "轮转 " + i });
      await writeProjectSnapshot(useWorkbenchStore.getState().project);
    }
  });
  const listed = await page.evaluate(async () => {
    const { listProjectSnapshots } = await import("/src/lib/snapshots.ts");
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    return listProjectSnapshots(useWorkbenchStore.getState().project.id);
  });
  expect(listed.length).toBe(5);
  expect(listed.every((item) => item.bytes < 200000)).toBeTruthy();

  await menu.click();
  await expect(page.getByLabel("快照列表").getByText("恢复快照")).toHaveCount(5);
  await page.getByLabel("工程名称").fill("当前未保存");
  await page.keyboard.press("Escape");
  await menu.click();
  await page.getByText("恢复快照").first().click();
  await expect(page.getByLabel("工程名称")).toHaveValue(/轮转|快照工程/);
  await menu.click();
  await page.getByText("一键清理全部快照").click();
  await page.getByText("确认清理全部快照").click();
  await expect(page.getByText("还没有可恢复的工程快照")).toBeVisible();
});
