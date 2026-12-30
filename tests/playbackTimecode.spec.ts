import { expect, test } from "@playwright/test";

test("连续 G 跳转、取消和 Esc 都及时释放时间码输入焦点", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByTitle("跳转时间码 (G)");
  const input = page.getByLabel("目标时间码");
  await expect(trigger).toBeVisible();
  // Rapidly reopen before WebKit's next layout. A hidden input that still
  // owns focus would consume the following G instead of opening the dialog.
  for (const query of ["1.4", "-5f", "0.4", "+4f", "0"]) {
    await page.keyboard.press("g");
    await input.fill(query);
    await page.keyboard.press("Enter");
  }
  await expect(trigger).toContainText("00:00.000");
  await page.keyboard.press("g");
  await input.fill("2");
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await expect(input).toHaveValue("00:00.000");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(input).toBeHidden();

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("预看切点、全角帧数和十帧步进，取消不碰播放头，确认只发出一次定位", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { blankProject, useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = blankProject();
    const shots = p.episodes[0].scenes[0].shots;
    shots[0].title = "站台";
    shots.push({ ...shots[0], id: "last", title: "车厢", number: 2 });
    store.getState().loadProject(p, null);
    const w = window as any;
    w.jumpLog = [];
    store.subscribe((s, prev) => {
      if (s.selectedShotId !== prev.selectedShotId || s.playheadUs !== prev.playheadUs)
        w.jumpLog.push([s.selectedShotId, s.playheadUs]);
    });
  });
  const log = () => page.evaluate(() => (window as any).jumpLog);
  const dialog = page.getByRole("dialog", { name: "跳转时间码" });
  const field = dialog.getByLabel("目标时间码");
  const hit = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  await page.keyboard.press("g");
  await expect(dialog.getByRole("status")).toContainText("站台");
  await hit("下一切点");
  await expect(field).toHaveValue("00:03.000");
  await expect(dialog.getByRole("status")).toContainText("车厢");
  await field.press("ArrowDown");
  await expect(field).toHaveValue("00:02.960");
  await expect(dialog.getByRole("status")).toContainText("站台");
  await field.press("Shift+ArrowUp");
  await expect(field).toHaveValue("00:03.360");
  await hit("上一切点");
  await expect(field).toHaveValue("00:03.000");
  await hit("后退一帧");
  await expect(field).toHaveValue("00:02.960");
  await hit("前进一帧");
  await expect(field).toHaveValue("00:03.000");
  await field.press("Escape");
  expect(await log()).toEqual([]);
  await page.keyboard.press("g");
  await field.fill("＋７６Ｆ");
  await expect(dialog.getByRole("status")).toContainText("76f");
  await field.press("Enter");
  await expect(dialog).toBeHidden();
  expect(await log()).toEqual([["last", 3040000]]);
  await page.keyboard.press("g");
  await field.fill("−２ｆ");
  await expect(dialog.getByRole("status")).toContainText("站台");
  await field.fill("20");
  await expect(dialog.getByRole("alert")).toContainText("超出");
  await expect(dialog.getByRole("button", { name: "跳转", exact: true })).toBeDisabled();
  await field.press("Enter");
  await expect(field).toBeFocused();
  await hit("片尾");
  await expect(field).toHaveValue("00:06.000");
  await hit("片头");
  await expect(field).toHaveValue("00:00.000");
  await field.press("Escape");
  expect(await log()).toEqual([["last", 3040000]]);
});

test("非整帧切点和片尾保留微秒，逐帧时不会累加毫秒截断", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { blankProject, useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = blankProject();
    p.settings.fps = "30000/1001";
    const shots = p.episodes[0].scenes[0].shots;
    shots[0].fallback_duration_us = 1002456;
    shots.push({ ...shots[0], id: "second", number: 2, fallback_duration_us: 1997777 });
    store.getState().loadProject(p, null);
  });
  const pos = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      return useWorkbenchStore.getState().playheadUs;
    });
  const field = page.getByLabel("目标时间码");
  await page.keyboard.press("g");
  await page.getByRole("button", { name: "下一切点", exact: true }).click();
  await field.press("Enter");
  expect(await pos()).toBe(1002456);
  await page.keyboard.press("g");
  await expect(field).toHaveValue("00:01.002");
  await field.press("Enter");
  expect(await pos()).toBe(1002456);
  await page.keyboard.press("g");
  await field.fill("００：００：００；０１");
  for (let i = 0; i < 29; i++) await field.press("ArrowUp");
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("00:00:01;00 DF");
  await field.press("Enter");
  expect(await pos()).toBe(1001000);
  await page.keyboard.press("g");
  await field.fill("00:03.000");
  await field.press("Enter");
  expect(await pos()).toBe(3000233);
});
