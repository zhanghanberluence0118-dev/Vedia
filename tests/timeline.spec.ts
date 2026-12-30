import { expect, test, type Locator, type Page } from "@playwright/test";
import { openEpisode, openThreeShots } from "./episode";

const timeline = (page: Page) => page.getByRole("region", { name: "粗剪时间线" });
const ruler = (page: Page) => timeline(page).getByRole("slider", { name: "时间标尺" });
const clips = (page: Page) => timeline(page).locator(".vtl-clip-body");

async function state(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    const shots = assembleEpisode(s.project);
    return {
      ids: s.selectedShotIds,
      primary: s.selectedShotId,
      order: shots.map((shot) => shot.shot_id),
      playhead: s.playheadUs,
      marks: s.marks,
      history: s.undoStack.length,
      first: shots[0]?.duration_us,
    };
  });
}

async function point(target: Locator, fraction = 0.5) {
  const box = (await target.boundingBox())!;
  return [box.x + box.width * fraction, box.y + box.height / 2] as const;
}

async function command(page: Page, name: string) {
  const handled = await page.evaluate(async (name) => {
    const { runWorkbenchCommand } = await import("/src/lib/commands.ts");
    return runWorkbenchCommand(name);
  }, name);
  expect(handled).toBe(true);
}

test("标尺按帧吸附，Alt 可绕过，取消拖动恢复位置，方向键精调", async ({ page }) => {
  await openThreeShots(page);
  const axis = ruler(page);
  const cut = { x: 12 + 3 * 72 - 4, y: 10 };
  await axis.click({ position: cut });
  const initial = await state(page);
  expect(initial.playhead).toBe(3000000);
  expect(initial.primary).toBe(initial.order[1]);
  await axis.click({ position: cut, modifiers: ["Alt"] });
  const unsnapped = await state(page);
  expect(unsnapped.playhead).toBe(2960000);
  const [x, y] = await point(axis);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y);
  await expect(timeline(page).getByRole("status")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await state(page)).toEqual(unsnapped);
  await axis.press("Shift+ArrowRight");
  expect((await state(page)).playhead).toBe(3360000);
  await axis.press("ArrowLeft");
  expect((await state(page)).playhead).toBe(3320000);
  await axis.press("End");
  expect((await state(page)).playhead).toBe(9000000);
  await axis.press("Home");
  expect((await state(page)).playhead).toBe(0);
});

test("反向框选包含首尾帧，标记点击不漂移，拖动按相对距离调整", async ({ page }) => {
  await openThreeShots(page);
  const rect = (await ruler(page).boundingBox())!;
  const x = rect.x + 12;
  const y = rect.y + 10;
  await page.keyboard.down("Shift");
  await page.mouse.move(x + 5 * 72, y);
  await page.mouse.down();
  await page.mouse.move(x + 72, y, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const start = await state(page);
  expect(start.marks).toEqual({ startUs: 1000000, endUs: 5040000 });
  const out = timeline(page).getByRole("button", { name: "定位出点" });
  await out.click();
  expect((await state(page)).playhead).toBe(5000000);
  expect((await state(page)).marks).toEqual(start.marks);
  const [a, b] = await point(out, 0.8);
  await page.keyboard.down("Alt");
  await page.mouse.move(a, b);
  await page.mouse.down();
  await page.mouse.move(a + 72, b);
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const extended = await state(page);
  expect(extended.marks).toEqual({ startUs: 1000000, endUs: 6040000 });
  expect(extended.history).toBe(start.history);
  const [c, d] = await point(timeline(page).getByRole("button", { name: "定位入点" }));
  await page.mouse.move(c, d);
  await page.mouse.down();
  await page.mouse.move(c + 100, d);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await state(page)).toEqual(extended);
  await command(page, "ripple");
  await expect(page.getByRole("dialog", { name: "波纹删除区间" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+x");
  expect((await state(page)).marks).toEqual({});
});

test("多选拖动保留镜内位置和标记，一次撤销，取消拖动保留选区", async ({ page }) => {
  await openThreeShots(page);
  const track = clips(page);
  await track.first().click();
  await track.last().click({ modifiers: ["Shift"] });
  const all = await state(page);
  expect(all.ids).toEqual(all.order);
  await track.nth(1).click({ modifiers: ["Control"] });
  expect((await state(page)).ids).toEqual([all.order[0], all.order[2]]);
  await track.first().click();
  await track.nth(1).click({ modifiers: ["Shift"] });
  expect((await state(page)).playhead).toBe(0);
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    s.setPlayheadUs(3400000);
    s.setMark("in");
  });
  const initial = await state(page);
  const [a, b, c] = initial.order;
  expect(initial.ids).toEqual([a, b]);
  const move = async () => {
    await page.mouse.move(...(await point(track.first())));
    await page.mouse.down();
    await page.mouse.move(...(await point(track.last(), 0.8)));
    await expect(timeline(page).getByRole("status")).toContainText("移动 2 镜");
  };
  await move();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await state(page)).toEqual(initial);
  await move();
  await page.mouse.up();
  expect(await state(page)).toEqual({
    ...initial,
    order: [c, a, b],
    playhead: 6400000,
    history: initial.history + 1,
  });
  await page.keyboard.press("Control+z");
  expect(await state(page)).toEqual(initial);
  await page.keyboard.press("Control+Shift+z");
  expect((await state(page)).order).toEqual([c, a, b]);
});

test("键盘移动和右键操作使用相同选区，取消批量删除不写历史", async ({ page }) => {
  await openThreeShots(page);
  const track = clips(page);
  await track.first().click();
  await page.keyboard.press("Shift+ArrowRight");
  const initial = await state(page);
  const [a, b, c] = initial.order;
  expect(initial.ids).toEqual([a, b]);
  await page.keyboard.press("Alt+ArrowRight");
  expect((await state(page)).order).toEqual([c, a, b]);
  await track.last().click({ button: "right" });
  const menu = page.getByRole("menu", { name: "所选镜头操作" });
  await menu.getByRole("menuitem", { name: "标记首镜至末镜" }).click();
  const marked = await state(page);
  expect(marked.ids).toEqual([a, b]);
  expect(marked.marks).toEqual({ startUs: 3000000, endUs: 9000000 });
  await timeline(page).getByRole("button", { name: "所选镜头操作" }).click();
  await menu.getByRole("menuitem", { name: "删除所选镜头" }).click();
  await expect(page.getByRole("dialog", { name: "删除镜头" })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await state(page)).toEqual(marked);
  await track.first().focus();
  await page.keyboard.press("Control+a");
  expect((await state(page)).ids).toEqual([c, a, b]);
  await page.keyboard.press("Escape");
  expect((await state(page)).ids).toEqual([b]);
});

test("拖边只预览，取消和过期工程拒绝写入，焦点手柄可逐帧修剪", async ({ page }) => {
  await openEpisode(page);
  const edge = timeline(page).getByTitle("拖动裁剪结尾").first();
  const [x, y] = await point(edge);
  const initial = await state(page);
  const preview = async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 72, y);
    const card = timeline(page).getByRole("status");
    await expect(card).toContainText("-25 帧");
    await expect(card.locator("video")).toHaveCount(1);
  };
  await preview();
  expect(await state(page)).toEqual(initial);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  expect(await state(page)).toEqual(initial);
  await preview();
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.getState().updateProjectMeta({ name: "新一版" });
  });
  await page.mouse.up();
  expect(await state(page)).toEqual({ ...initial, history: initial.history + 1 });
  await edge.press("ArrowLeft");
  expect((await state(page)).first).toBe(2960000);
  await edge.press("Shift+ArrowLeft");
  expect((await state(page)).first).toBe(2560000);
  await edge.press("Shift+ArrowRight");
  expect((await state(page)).first).toBe(2960000);
});

test("精修可输入帧偏移，输入期间不触发时间线快捷键", async ({ page }) => {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const state = useWorkbenchStore.getState();
    const [first] = assembleEpisode(state.project);
    state.updateTake(first.shot_id, "picture", first.picture_take!.id, { trim_out_us: 2000000 });
  });
  await command(page, "trim");
  const dialog = page.getByRole("dialog", { name: "双画面精修" });
  const field = dialog.getByLabel("输入帧偏移");
  // Let the dialog finish restoring its initial slider focus before typing.
  // Check the text itself so a missed keystroke cannot pass as validation.
  await expect(dialog.getByRole("slider")).toBeFocused();
  await field.click();
  await expect(field).toBeFocused();
  await field.press("ControlOrMeta+a");
  await field.pressSequentially("26");
  await expect(field).toHaveValue("26");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("button", { name: "应用精修" })).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("25");
  await field.fill("12");
  await expect(dialog).toContainText("切点 00:02.480");
  await expect(dialog.getByRole("slider")).toHaveValue("12");
  await field.press("Enter");
  await expect(dialog.getByRole("slider")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect((await state(page)).first).toBe(2480000);
  const title = page.getByLabel("工程名称", { exact: true });
  await title.fill("测试");
  await title.press("s");
  await title.press("t");
  await title.press("Equal");
  await expect(dialog).toHaveCount(0);
  await expect(timeline(page).getByLabel("吸附切点")).toHaveAttribute("aria-pressed", "true");
  await expect(timeline(page).getByLabel("时间线缩放")).toHaveAttribute(
    "aria-valuetext",
    "72.0 像素/秒",
  );
});

test("滚轮以鼠标位置缩放，平移保持暂停位置，命令和键盘共同控制视图", async ({ page }) => {
  await openThreeShots(page);
  const view = timeline(page).locator(".vtl-scroll");
  const rect = (await view.boundingBox())!;
  await expect(timeline(page).getByLabel("时间线缩放")).toHaveAttribute(
    "aria-valuetext",
    "72.0 像素/秒",
  );
  await view.dispatchEvent("wheel", {
    clientX: rect.x + 412,
    clientY: rect.y + 12,
    deltaY: -200,
    ctrlKey: true,
    cancelable: true,
  });
  const scroll = () => view.evaluate((el) => el.scrollLeft);
  await expect.poll(scroll).toBeGreaterThan(500);
  const scaled = await scroll();
  expect((scaled + 400) / (Math.E * 72)).toBeCloseTo(400 / 72, 2);
  await view.dispatchEvent("wheel", { deltaY: -120, cancelable: true });
  await expect.poll(scroll).toBe(scaled - 120);
  expect((await state(page)).playhead).toBe(0);
  await command(page, "zoom-fit");
  await expect.poll(scroll).toBe(0);
  await expect(timeline(page).getByLabel("适配整集")).toHaveAttribute("aria-pressed", "true");
  await command(page, "snap");
  await expect(timeline(page).getByLabel("吸附切点")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("s");
  await expect(timeline(page).getByLabel("吸附切点")).toHaveAttribute("aria-pressed", "true");
  await command(page, "zoom-in");
  await expect(timeline(page).getByLabel("适配整集")).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Backslash");
  await expect(timeline(page).getByLabel("适配整集")).toHaveAttribute("aria-pressed", "true");
});

test("千镜头先展示整集，双击放大并跟随播放头到尾帧，节点数随视口受限", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    const project = structuredClone(s.project);
    const episode = project.episodes[0],
      scene = episode.scenes[0];
    episode.scenes = [scene];
    scene.shots = Array.from({ length: 1000 }, (_, i) => ({
      ...structuredClone(scene.shots[0]),
      id: "shot-" + i,
      number: i + 1,
      title: "镜头 " + (i + 1),
    }));
    s.loadProject(project, null);
  });
  const area = timeline(page);
  const overview = area.getByRole("button", { name: "整集画面概览" });
  await expect(overview).toBeVisible();
  expect(await area.locator("*").count()).toBeLessThan(350);
  await overview.dblclick();
  await expect(overview).toHaveCount(0);
  const selected = (await state(page)).primary!;
  expect(Math.abs(Number(selected.replace("shot-", "")) - 500)).toBeLessThanOrEqual(2);
  expect(await clips(page).count()).toBeLessThan(30);
  await ruler(page).press("End");
  await expect(area.locator('[data-shot-drop="shot-999"]')).toBeInViewport();
  expect((await state(page)).primary).toBe("shot-999");
  await command(page, "zoom-fit");
  await expect(overview).toBeVisible();
});

test("胶片采样遵循素材入出点，关闭后清除画格", async ({ page }) => {
  await openEpisode(page);
  await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const { setSampleSheets } = await import("/src/lib/sampleMedia.ts");
    const s = useWorkbenchStore.getState();
    const first = assembleEpisode(s.project)[0];
    setSampleSheets(
      new Map([
        [
          first.picture_asset!.source_path,
          "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='1024'%20height='72'/%3E",
        ],
      ]),
    );
    s.updateTake(first.shot_id, "picture", first.picture_take!.id, { trim_in_us: 1500000 });
  });
  const cells = clips(page).first().locator("[data-sample]");
  // Loading the voice and music lanes shrinks the picture track. Keep
  // the real ResizeObserver in the test and wait for the second cell,
  // rather than sampling an interim layout with the old track height.
  await expect(cells.nth(1)).toBeVisible();
  const indices = await cells.evaluateAll((els) =>
    els.map((e) => Number(e.getAttribute("data-sample"))),
  );
  expect(indices.length).toBeGreaterThan(1);
  expect(indices.every((n) => n >= 4 && n < 8)).toBe(true);
  const toggle = timeline(page).getByRole("button", { name: "胶片模式" });
  await toggle.click();
  await expect(timeline(page).locator("[data-filmstrip]")).toHaveCount(0);
  await toggle.click();
  await expect(cells.first()).toBeVisible();
});

test("窄屏和常用桌面窗口均能直接使用主工具，轨道无垂直溢出", async ({ page }) => {
  await page.goto("/");
  // Navigation may finish before React has mounted the keyboard shortcuts.
  await expect(page.getByRole("textbox", { name: "工程名称" })).toHaveValue("未命名工程");
  await page.keyboard.press("i");
  await page.keyboard.press("o");
  const area = timeline(page);
  for (const [width, height] of [
    [390, 844],
    [1100, 700],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(area).toBeVisible();
    await expect(area.getByRole("button", { name: "放大时间线" })).toBeInViewport({ ratio: 1 });
    await expect(area.getByRole("button", { name: "波纹删除区间" })).toBeInViewport({ ratio: 1 });
    const sizes = await area.evaluate((el) => {
      const toolbar = el.querySelector(".vtl-tools")!;
      const track = el.querySelector(".vtl-scroll")!;
      return [toolbar.scrollWidth - toolbar.clientWidth, track.scrollHeight - track.clientHeight];
    });
    expect(sizes).toEqual([0, 0]);
  }
});
