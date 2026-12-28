import { test, expect, type Page } from "@playwright/test";

async function seedBin(page: Page) {
  await page.goto("/");
  await page.evaluate(async () => {
    const { useWorkbenchStore: store, assembleEpisode } = await import(
      "/src/store/useWorkbenchStore.ts"
    );
    const asset = (
      id: string,
      file_name: string,
      kind: "video" | "audio" | "image",
      duration_us: number,
    ) => ({
      id,
      file_name,
      kind,
      duration_us,
      source_path: `/tmp/${file_name}`,
      has_audio: kind !== "image",
      thumbnail_path: null,
      width: kind === "audio" ? null : 1080,
      height: kind === "audio" ? null : 1920,
      fps: kind === "video" ? "25/1" : null,
    });
    const state = store.getState();
    state.importAssets([
      asset("pic-a", "S01_01.mp4", "video", 3_000_000),
      asset("pic-b", "S01_02.mp4", "video", 2_000_000),
      asset("voice-a", "S01_01.wav", "audio", 3_000_000),
      asset("bgm-a", "片头bgm.wav", "audio", 8_000_000),
    ]);
    const shot = assembleEpisode(store.getState().project)[0];
    store.getState().attachAssetsToShot(shot.shot_id, "picture", [
      store.getState().project.assets.find((item) => item.id === "pic-a")!,
    ]);
  });
}

test("素材库可按类型和关键字筛选，并在网格/列表间切换", async ({ page }) => {
  await seedBin(page);
  await page.getByRole("button", { name: "素材库" }).click();
  const bin = page.getByLabel("素材库");
  await expect(bin).toBeVisible();
  await expect(bin.getByText("S01_01.mp4")).toBeVisible();
  await bin.getByRole("button", { name: "配音", exact: true }).click();
  await expect(bin.getByText("S01_01.wav")).toBeVisible();
  await expect(bin.getByText("S01_01.mp4")).toHaveCount(0);
  await bin.getByRole("button", { name: "配乐", exact: true }).click();
  await expect(bin.getByText("片头bgm.wav")).toBeVisible();
  await bin.getByRole("button", { name: "全部", exact: true }).click();
  await bin.getByLabel("筛选素材").fill("S01_02");
  await expect(bin.getByText("S01_02.mp4")).toBeVisible();
  await expect(bin.getByText("S01_01.mp4")).toHaveCount(0);
  await bin.getByLabel("筛选素材").fill("镜头1");
  await expect(bin.getByText("S01_01.mp4")).toBeVisible();
  await bin.getByLabel("筛选素材").fill("");
  await bin.getByTitle("列表视图").click();
  await expect(bin.getByText("25 fps").first()).toBeVisible();
  await expect(bin.getByText("3.00s").first()).toBeVisible();
  await bin.getByTitle("网格视图").click();
  await expect(bin.getByText("1080×1920").first()).toBeVisible();
});

test("素材库使用计数随入轨变化，并可插入或替换当前镜头", async ({ page }) => {
  await seedBin(page);
  await page.getByRole("button", { name: "素材库" }).click();
  const bin = page.getByLabel("素材库");
  await expect(bin.getByText("已入轨 1 次").first()).toBeVisible();
  await expect(bin.getByText("未使用").first()).toBeVisible();

  await bin.getByText("S01_02.mp4").click();
  await bin.getByRole("button", { name: "插入时间线" }).click();
  await expect(page.locator("aside:first-child [data-shot-drop]")).toHaveCount(4);
  await expect(page.locator("aside:first-child").getByText("镜头 2", { exact: true })).toHaveCount(1);
  await expect(page.locator("aside:first-child").getByText("镜头 4", { exact: true })).toHaveCount(1);
  const inserted = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const project = useWorkbenchStore.getState().project;
    return project.episodes[0].scenes[0].shots.map((shot) => shot.picture_takes[0]?.asset_id ?? null);
  });
  expect(inserted).toContain("pic-b");

  await page.locator("aside:first-child [data-shot-drop]").first().click();
  await bin.getByText("S01_02.mp4").click();
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    const shot = state.project.episodes[0].scenes[0].shots[0];
    const take = shot.picture_takes[0];
    state.updateTake(shot.id, "picture", take.id, {
      trim_in_us: 200_000,
      trim_out_us: 1_800_000,
      volume: 0.7,
      note: "保留备注",
    });
    state.updateShotText(shot.id, { dialogue_text: "原字幕还在", subtitle_enabled: true });
  });
  await bin.getByRole("button", { name: "替换当前镜头" }).click();
  const replaced = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const shot = useWorkbenchStore.getState().project.episodes[0].scenes[0].shots[0];
    const take = shot.picture_takes.find((item) => item.id === shot.active_picture_id)!;
    return {
      asset: take.asset_id,
      trim_in_us: take.trim_in_us,
      trim_out_us: take.trim_out_us,
      volume: take.volume,
      note: take.note,
      dialogue: shot.dialogue_text,
      subtitle: shot.subtitle_enabled,
    };
  });
  expect(replaced).toMatchObject({
    asset: "pic-b",
    trim_in_us: 200_000,
    trim_out_us: 1_800_000,
    volume: 0.7,
    note: "保留备注",
    dialogue: "原字幕还在",
    subtitle: true,
  });
});

test("批量命名配对算法、建镜，以及短素材替换会夹紧裁剪", async ({ page }) => {
  await page.goto("/");
  const pairing = await page.evaluate(async () => {
    const { pairMediaFiles, pairingKey } = await import("/src/lib/pairing.ts");
    const files = [
      { id: "p1", file_name: "S01_01.mp4", kind: "video" as const },
      { id: "v1", file_name: "S01_01.wav", kind: "audio" as const },
      { id: "p2", file_name: "01.mp4", kind: "video" as const },
      { id: "v2", file_name: "01.mp3", kind: "audio" as const },
      { id: "p3", file_name: "EP01-02.mov", kind: "video" as const },
      { id: "v3", file_name: "EP01-02.m4a", kind: "audio" as const },
      { id: "p4", file_name: "scene1_shot2.mp4", kind: "video" as const },
      { id: "v4", file_name: "scene1_shot2.wav", kind: "audio" as const },
      { id: "u1", file_name: "orphan.png", kind: "image" as const },
      { id: "m1", file_name: "片头bgm.wav", kind: "audio" as const },
    ];
    return {
      keys: [
        pairingKey("S01_01.mp4") === pairingKey("S01_01.wav"),
        pairingKey("01.mp4") === pairingKey("01.mp3"),
        pairingKey("EP01-02.mov") === pairingKey("EP01-02.m4a"),
        pairingKey("scene1_shot2.mp4") === pairingKey("scene1_shot2.wav"),
      ],
      result: pairMediaFiles(files),
    };
  });
  expect(pairing.keys).toEqual([true, true, true, true]);
  expect(pairing.result.pairs).toHaveLength(4);
  expect(pairing.result.unpairedPictures.map((item) => item.id)).toEqual(["u1"]);
  expect(pairing.result.music.map((item) => item.id)).toEqual(["m1"]);

  await page.getByRole("button", { name: "批量导入素材" }).click();
  const dialog = page.getByRole("dialog", { name: "批量导入与配对" });
  await expect(dialog).toBeVisible();
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().importAssets([
      {
        id: "pair-p",
        file_name: "S01_03.mp4",
        kind: "video",
        duration_us: 2_000_000,
        source_path: "/tmp/S01_03.mp4",
        has_audio: false,
        thumbnail_path: null,
        width: 1080,
        height: 1920,
        fps: "25/1",
      },
      {
        id: "pair-v",
        file_name: "S01_03.wav",
        kind: "audio",
        duration_us: 2_000_000,
        source_path: "/tmp/S01_03.wav",
        has_audio: true,
        thumbnail_path: null,
        width: null,
        height: null,
      },
    ]);
    useWorkbenchStore.getState().applyPairedShots([
      { pictureId: "pair-p", voiceId: "pair-v", title: "S01_03" },
    ]);
  });
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByText("S01_03 · 抽卡版本池")).toBeVisible();

  const clamped = await page.evaluate(async () => {
    const { relinkAssetInProject } = await import("/src/lib/relink.ts");
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    const shot = state.project.episodes[0].scenes[0].shots.find((item) => item.title === "S01_03")!;
    state.updateShotText(shot.id, { dialogue_text: "配对字幕", subtitle_enabled: true });
    const take = shot.picture_takes[0];
    state.updateTake(shot.id, "picture", take.id, {
      trim_in_us: 100_000,
      trim_out_us: 1_800_000,
      volume: 0.5,
      note: "重链备注",
    });
    const current = useWorkbenchStore.getState().project;
    const { project, report } = relinkAssetInProject(current, "pair-p", {
      id: "new-p",
      file_name: "S01_03.mp4",
      kind: "video",
      duration_us: 900_000,
      source_path: "/moved/S01_03.mp4",
      has_audio: false,
      thumbnail_path: "data:image/jpeg;base64,xxxx",
      width: 1080,
      height: 1920,
      fps: "25/1",
    });
    const nextShot = project.episodes[0].scenes[0].shots.find((item) => item.title === "S01_03")!;
    const nextTake = nextShot.picture_takes[0];
    const { sanitizeProjectForSave, projectJsonHasHeavyCache } = await import("/src/lib/relink.ts");
    const saved = JSON.stringify(sanitizeProjectForSave(project));
    return {
      clamped: report.clamped,
      trim_in_us: nextTake.trim_in_us,
      trim_out_us: nextTake.trim_out_us,
      volume: nextTake.volume,
      note: nextTake.note,
      dialogue: nextShot.dialogue_text,
      subtitle: nextShot.subtitle_enabled,
      path: project.assets.find((item) => item.id === "pair-p")?.source_path,
      heavy: projectJsonHasHeavyCache(saved),
      schema: JSON.parse(saved).schema_version,
    };
  });
  expect(clamped).toMatchObject({
    clamped: true,
    trim_in_us: 100_000,
    trim_out_us: 900_000,
    volume: 0.5,
    note: "重链备注",
    dialogue: "配对字幕",
    subtitle: true,
    path: "/moved/S01_03.mp4",
    heavy: false,
    schema: 2,
  });
});

test("旧版 v2 工程缺少新字段仍可装配，保存结果不含大缓存", async ({ page }) => {
  await page.goto("/");
  const loaded = await page.evaluate(async () => {
    const { assembleEpisode, useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const { sanitizeProjectForSave, projectJsonHasHeavyCache } = await import("/src/lib/relink.ts");
    const legacy = {
      schema_version: 2,
      id: "legacy",
      name: "旧工程",
      created_at: "2024-01-01T00:00:00Z",
      updated_at: "2024-01-01T00:00:00Z",
      settings: {
        width: 1080,
        height: 1920,
        aspect: "9:16",
        fps: "25/1",
        audio_sample_rate: 48000,
      },
      assets: [
        {
          id: "a1",
          source_path: "blob:legacy",
          file_name: "legacy.mp4",
          kind: "video",
          duration_us: 3_000_000,
          width: 1080,
          height: 1920,
          has_audio: true,
          thumbnail_path: "data:image/jpeg;base64,aaaa",
        },
      ],
      episodes: [
        {
          id: "e1",
          number: 1,
          title: "第 1 集",
          bgm_clips: [],
          scenes: [
            {
              id: "s1",
              number: 1,
              title: "第 1 场",
              shots: [
                {
                  id: "sh1",
                  number: 1,
                  title: "镜头 1",
                  picture_description: "",
                  dialogue_text: "旧字幕",
                  picture_takes: [
                    {
                      id: "t1",
                      asset_id: "a1",
                      label: "v1",
                      trim_in_us: 0,
                      trim_out_us: 3_000_000,
                      volume: 1,
                      rating: "normal",
                      note: "",
                      created_at: "2024-01-01T00:00:00Z",
                    },
                  ],
                  active_picture_id: "t1",
                  voice_takes: [],
                  active_voice_id: null,
                  subtitle_enabled: true,
                  fallback_duration_us: 3_000_000,
                },
              ],
            },
          ],
        },
      ],
      active_episode_id: "e1",
    };
    useWorkbenchStore.getState().loadProject(legacy as any, null);
    const assembled = assembleEpisode(useWorkbenchStore.getState().project);
    const saved = JSON.stringify(sanitizeProjectForSave(useWorkbenchStore.getState().project));
    return {
      shots: assembled.length,
      dialogue: assembled[0].dialogue_text,
      fps: useWorkbenchStore.getState().project.assets[0].fps ?? null,
      heavy: projectJsonHasHeavyCache(saved),
      schema: JSON.parse(saved).schema_version,
    };
  });
  expect(loaded).toEqual({
    shots: 1,
    dialogue: "旧字幕",
    fps: null,
    heavy: false,
    schema: 2,
  });
});
