import { expect, test, type Locator, type Page } from "@playwright/test";

function button(dialog: Locator, name: string) {
  return dialog.getByRole("button", { name, exact: true });
}
async function sheet(page: Page) {
  const trigger = page.getByRole("button", { name: /^剪辑方案/ });
  if (!(await trigger.count()))
    await page.getByRole("button", { name: "分镜列表", exact: true }).click();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "整集剪辑方案", exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("方案名称支持合成输入、键盘保存与重命名，删除先聚焦取消并可撤销", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toBeVisible();
  const dialog = await sheet(page);
  const name = dialog.getByLabel("方案名称", { exact: true });
  const cancel = button(dialog, "取消");
  const selected = dialog
    .getByRole("region", { name: "已存方案" })
    .getByRole("button", { pressed: true });
  await expect(name).toBeFocused();
  await name.fill("  Café  ");
  await name.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await expect(dialog).toContainText("本集方案 · 0");
  await name.press("Enter");
  await expect(selected).toBeFocused();
  await expect(selected).toContainText("Café");
  await name.fill("Cafe\u0301");
  await expect(button(dialog, "保存当前为方案")).toBeDisabled();
  await expect(dialog.getByRole("alert")).toHaveText("该方案名已存在");
  await name.press("Escape");
  await expect(name).toHaveValue("");
  await name.fill("剪辑乙");
  await name.press("Enter");
  await expect(selected).toBeFocused();
  await selected.press("F2");
  const rename = dialog.getByLabel("新的方案名称");
  await expect(rename).toBeFocused();
  await rename.fill(" Café ");
  await expect(button(dialog, "保存名称")).toBeDisabled();
  await rename.press("Escape");
  await expect(selected).toBeFocused();
  await expect(selected).toContainText("剪辑乙");
  await selected.press("F2");
  await rename.fill("对白版");
  await rename.press("Enter");
  await expect(selected).toHaveText(/^对白版/);
  await expect(selected).toBeFocused();
  await selected.press("Delete");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alertdialog")).toHaveCount(0);
  await expect(selected).toHaveText(/^对白版/);
  await expect(selected).toBeFocused();
  await selected.press("Backspace");
  await button(dialog, "确认删除方案").click();
  await expect(selected).toHaveText(/^Café/);
  await expect(selected).toBeFocused();
  await selected.press("Delete");
  await button(dialog, "确认删除方案").click();
  await expect(name).toBeFocused();
  await expect(dialog).toContainText("本集方案 · 0");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.getByText("剪辑方案 1")).toBeVisible();
});

test("窄窗恢复和删除确认只属于发起时的剪辑，重开同一工程取消待办", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto("/?example=last-train");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const dialog = await sheet(page);
  await dialog.getByRole("button", { name: /^留白版/ }).click();
  const restore = button(dialog, "恢复左侧方案");
  await restore.click();
  await expect(button(dialog, "取消")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(restore).toBeFocused();
  await restore.click();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    s.updateShotText(s.project.episodes[0].scenes[0].shots[0].id, { title: "未确认的新内容" });
  });
  await expect(dialog.getByRole("alertdialog")).toHaveCount(0);
  await expect(dialog).toContainText("未确认的新内容");
  await button(dialog, "删除方案").click();
  await expect(button(dialog, "取消")).toBeFocused();
  await page.evaluate(async () => {
    const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const s = store.getState();
    s.loadProject(s.project, null);
  });
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState();
      const ep = s.project.episodes[0];
      return [ep.scenes[0].shots[0].title, ep.cuts.length, s.undoStack.length];
    }),
  ).toEqual(["未确认的新内容", 2, 0]);
});

test("大集切换、分页和搜索只展示当前页，输入全角序号可直达末镜", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toBeVisible();
  const stats = await page.evaluate(async () => {
    const { useWorkbenchStore: store, blankProject } = await import("/src/store/useWorkbenchStore.ts");
    const { sameCut, indexCut, compareCuts } = await import("/src/lib/cuts.ts");
    const project = blankProject(),
      episode = project.episodes[0],
      scene = episode.scenes[0];
    const asset = {
      id: "m1",
      kind: "image",
      file_name: "离线.jpg",
      source_path: "offline://asset/m1",
      thumbnail_path: null,
      width: 1280,
      height: 720,
      duration_us: 3000000,
      has_audio: false,
    };
    project.assets = [asset];
    const take = {
      asset_id: asset.id,
      trim_in_us: 0,
      trim_out_us: 3000000,
      volume: 1,
      muted: false,
      note: "编辑备注",
      rating: "normal",
      created_at: project.created_at,
    };
    const base = scene.shots[0];
    scene.shots = Array.from({ length: 1200 }, (_, i) => ({
      ...base,
      id: "s" + i,
      number: i + 1,
      title: "镜头 " + (i + 1),
      dialogue_text: "现场对白 " + (i + 1),
      picture_takes: Array.from({ length: 6 }, (_, j) => ({
        ...take,
        label: "v" + (j + 1),
        id: "v" + i + "-" + j,
      })),
    }));
    const altered = [
      {
        ...scene,
        shots: scene.shots.map((shot, i) => ({ ...shot, dialogue_text: "旧对白 " + (i + 1) })),
      },
    ];
    const detached = structuredClone(altered);
    episode.cuts = Array.from({ length: 32 }, (_, i) => ({
      id: "c" + i,
      name: "剪辑稿 " + (i + 1),
      created_at: project.created_at,
      bgm_clips: [],
      scenes: i % 3 === 0 ? detached : altered,
    }));
    store.getState().loadProject(project, null);
    const start = performance.now();
    const same = episode.cuts.filter((c) => sameCut(episode, c)).length;
    const compared = performance.now();
    const count = compareCuts(indexCut(episode.cuts[0]), indexCut(episode)).length;
    return { same, count, checkMs: compared - start, diffMs: performance.now() - compared };
  });
  expect(stats.same).toBe(0);
  expect(stats.count).toBe(1200);
  const dialog = await sheet(page);
  const nav = dialog.getByRole("region", { name: "已存方案" });
  const selected = nav.getByRole("button", { pressed: true });
  const changes = dialog.getByRole("region", { name: "剪辑变化" });
  const rows = changes.getByRole("article");
  await expect(selected).toBeFocused();
  await expect(nav.getByRole("button", { name: /^剪辑稿 / })).toHaveCount(14);
  await expect(rows).toHaveCount(20);
  const nodes = await dialog.locator("*").count();
  expect(nodes).toBeLessThan(800);
  if (process.env.VEDIA_CUT_BENCH) console.log({ ...stats, nodes });
  await selected.press("PageDown");
  await expect(selected).toContainText("剪辑稿 15");
  await selected.press("ArrowDown");
  await expect(selected).toContainText("剪辑稿 16");
  await selected.press("End");
  await expect(selected).toContainText("剪辑稿 32");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(selected).toBeFocused();
  await expect(selected).toBeInViewport({ ratio: 0.98 });
  await page.setViewportSize({ width: 1100, height: 700 });
  await selected.press("Home");
  await expect(selected).toHaveAttribute("title", "剪辑稿 1");
  await selected.press("Control+f");
  const find = dialog.getByRole("searchbox", { name: "查找方案" });
  await expect(find).toBeFocused();
  await find.fill("剪辑稿 ３２");
  await expect(button(dialog, "删除方案")).toBeDisabled();
  await expect(button(dialog, "恢复左侧方案")).toBeDisabled();
  await find.press("Enter");
  await expect(selected).toContainText("剪辑稿 32");
  await expect(selected).toBeFocused();
  await selected.press("F2");
  const rename = dialog.getByLabel("新的方案名称");
  await rename.fill("另存对白版");
  await rename.press("Enter");
  await expect(selected).toContainText("另存对白版");
  await expect(selected).toBeFocused();
  const target = dialog.getByLabel("对比目标");
  await target.selectOption({ label: "剪辑稿 1" });
  await selected.press("ArrowUp");
  await expect(selected).toContainText("剪辑稿 31");
  await expect(target).toHaveValue("c0");
  await selected.press("Home");
  await expect(target).toHaveValue("c30");
  await target.selectOption({ label: "当前剪辑" });
  await button(dialog, "变化下一页").click();
  await expect(rows.first()).toContainText("旧对白 21");
  await changes.press("PageUp");
  await expect(rows.first()).toContainText("旧对白 1");
  await changes.press("Control+f");
  const lookup = dialog.getByRole("searchbox", { name: "查找变化" });
  await lookup.fill("旧对白 ＃１２００");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("现场对白 1200");
  await lookup.press("Escape");
  await expect(lookup).toHaveValue("");
  await lookup.press("Escape");
  await expect(button(dialog, "查找变化")).toBeFocused();
  await expect(rows).toHaveCount(20);
  for (const [width, height] of [
    [768, 520],
    [700, 420],
    [320, 540],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(button(dialog, "恢复左侧方案")).toBeInViewport({ ratio: 0.98 });
  }
  await page.setViewportSize({ width: 320, height: 360 });
  await button(dialog, "变化下一页").click();
  await expect(rows.first()).toContainText("旧对白 21");
  await expect(rows.first()).toBeInViewport({ ratio: 0.98 });
  await changes.press("PageDown");
  await expect(rows.first()).toContainText("旧对白 41");
  await expect(rows.first()).toBeInViewport({ ratio: 0.98 });
});

test("首次载入途中重新打开同 ID 工程不带出旧面板，关闭后归还入口焦点", async ({ page }) => {
  let release!: () => void;
  const delay = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/src\/components\/EpisodeCuts\.tsx(?:\?.*)?$/, async (route) => {
    await delay;
    await route.continue();
  });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: /^剪辑方案/ });
  const dialog = page.getByRole("dialog", { name: "整集剪辑方案", exact: true });
  const loading = page.getByRole("dialog", { name: "正在打开" });
  await trigger.click();
  try {
    await expect(loading).toBeVisible();
    await page.evaluate(async () => {
      const { useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
      const s = store.getState();
      s.loadProject(s.project, null);
    });
    await expect(loading).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    release();
  }
  await page.evaluate(async () => {
    await import("/src/components/EpisodeCuts.tsx");
  });
  await expect(dialog).toHaveCount(0);
  await trigger.click();
  await expect(dialog.getByLabel("方案名称")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
