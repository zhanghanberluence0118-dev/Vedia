import { test, expect } from "@playwright/test";

test("长剧集 100 镜：组装、切镜、方案比较和保存保持可交互", async ({ page }) => {
  await page.goto("/");
  const stats = await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const { indexCut, compareCuts, sameCut } = await import("/src/lib/cuts.ts");
    const state = useWorkbenchStore.getState();
    const sceneId = state.project.episodes[0].scenes[0].id;
    for (let i = state.project.episodes[0].scenes[0].shots.length; i < 100; i++) {
      useWorkbenchStore.getState().addShot(sceneId);
    }
    const project = useWorkbenchStore.getState().project;
    const shots = project.episodes[0].scenes[0].shots;
    if (shots.length !== 100) throw new Error("未能生成 100 个镜头");

    const assembleStart = performance.now();
    let assembled = 0;
    for (let i = 0; i < 80; i++) assembled = assembleEpisode(project).length;
    const assembleMs = performance.now() - assembleStart;

    const mutateStart = performance.now();
    for (let i = 0; i < 40; i++) {
      useWorkbenchStore.getState().selectShot(shots[i].id);
      useWorkbenchStore.getState().updateShotText(shots[i].id, { title: `镜头 ${i + 1} · 调节` });
    }
    const mutateMs = performance.now() - mutateStart;

    useWorkbenchStore.getState().saveCut("长剧集初剪");
    const episode = useWorkbenchStore.getState().project.episodes[0];
    const cut = episode.cuts![0];
    const compareStart = performance.now();
    const changes = compareCuts(indexCut(cut), indexCut(episode));
    const same = sameCut(episode, cut);
    const compareMs = performance.now() - compareStart;

    const saveStart = performance.now();
    const json = JSON.stringify(useWorkbenchStore.getState().project);
    const saveMs = performance.now() - saveStart;
    return {
      assembled,
      assembleMs,
      mutateMs,
      compareMs,
      saveMs,
      changes: changes.length,
      same,
      bytes: json.length,
      undo: useWorkbenchStore.getState().undoStack.length,
    };
  });
  console.log("long-episode frontend bench", stats);
  expect(stats.assembled).toBe(100);
  expect(stats.assembleMs).toBeLessThan(400);
  expect(stats.mutateMs).toBeLessThan(1500);
  expect(stats.compareMs).toBeLessThan(400);
  expect(stats.saveMs).toBeLessThan(400);
  expect(stats.undo).toBeLessThanOrEqual(40);
  await expect(page.locator("aside:first-child [data-shot-drop]")).toHaveCount(100);
  await page.keyboard.press("End");
  await expect(page.getByText("100 镜", { exact: false })).toBeVisible();
});
