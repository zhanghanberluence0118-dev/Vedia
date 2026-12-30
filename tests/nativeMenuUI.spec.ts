import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { macDesktop, macEvent, macState } from "./nativeDesktop";

const menu = (page: Page, id: string) => macEvent(page, "vedia:menu", id);
const title = (page: Page) => page.getByRole("textbox", { name: "工程名称" });
const last = (page: Page) => page.evaluate(() => (window as any).vediaMac.contexts.at(-1));
async function launch(page: Page, enabled = true) {
  await macDesktop(page, [], enabled);
  await page.goto("/");
  await expect
    .poll(() => last(page))
    .toMatchObject({ attached: true, blocked: false, canUndo: false, canRedo: false });
}
async function snapshot(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    return {
      history: s.undoStack.length,
      future: s.redoStack.length,
      names: s.project.episodes[0].scenes.flatMap((sc) => sc.shots.map((shot) => shot.title)),
      title: s.project.name,
    };
  });
}
function commandKey(page: Page, code: string, shiftKey = false) {
  return page.evaluate(
    ({ code, shiftKey }) =>
      !document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Key" + code,
          key: code.toLowerCase(),
          metaKey: true,
          shiftKey,
          cancelable: true,
          bubbles: true,
        }),
      ),
    { code, shiftKey },
  );
}

test("macOS 菜单动作与 Rust 契约逐项一致，原生与界面共用命令和实时可用性", async ({ page }) => {
  await launch(page);
  const declared = await page.evaluate(async () => {
    const { macMenuCommands } = await import("/src/components/useMacMenu.ts");
    return [...macMenuCommands];
  });
  const native = await readFile("src-tauri/src/menu.rs", "utf8");
  const ids = Array.from(native.matchAll(/\bAction\(\s*"([^"]+)"/g), (m) => m[1]);
  expect(declared.slice().sort()).toEqual(ids.sort());
  expect(new Set(ids).size).toBe(37);
  const initial = await snapshot(page);
  await menu(page, "take-1");
  await menu(page, "unavailable");
  await menu(page, "undo");
  await expect(page.getByText("没有可撤销的操作")).toBeVisible();
  await menu(page, "split");
  await expect(page.getByText("请将播放头移至镜头内")).toBeVisible();
  expect(await snapshot(page)).toEqual(initial);
  await menu(page, "duplicate");
  expect((await snapshot(page)).names).toHaveLength(2);
  await expect.poll(() => last(page)).toMatchObject({ canUndo: true, canRedo: false });
  await menu(page, "undo");
  await expect.poll(() => last(page)).toMatchObject({ canUndo: false, canRedo: true });
  expect((await snapshot(page)).names).toHaveLength(1);
  await menu(page, "redo");
  expect((await snapshot(page)).names).toHaveLength(2);
  await menu(page, "workspace-select");
  await expect(page.getByRole("radio", { name: "选片" })).toHaveAttribute("aria-checked", "true");
  await menu(page, "workspace-review");
  await expect(page.getByRole("radio", { name: "审片" })).toHaveAttribute("aria-checked", "true");
  await menu(page, "search-shots");
  await expect(page.getByLabel("查找分镜")).toBeFocused();
});

test("输入框保留文本撤销、输入法及模态的保护，已接通时一次加速键只会执行一次", async ({ page }) => {
  await launch(page);
  await title(page).fill("还没有保存");
  await expect.poll(() => last(page)).toMatchObject({ typing: true, canUndo: true });
  const typed = await snapshot(page);
  await menu(page, "undo");
  expect(await snapshot(page)).toEqual(typed);
  await title(page).dispatchEvent("compositionstart");
  await expect.poll(() => last(page)).toMatchObject({ blocked: true });
  await menu(page, "project-save");
  expect((await macState(page)).saved).toHaveLength(0);
  await title(page).dispatchEvent("compositionend");
  await title(page).press("Enter");
  await expect.poll(() => last(page)).toMatchObject({ typing: false, blocked: false });
  await menu(page, "duplicate");
  const before = await snapshot(page);
  await commandKey(page, "Z");
  await menu(page, "undo");
  expect((await snapshot(page)).history).toEqual(before.history - 1);
  await expect(title(page)).toHaveValue("还没有保存");
  await commandKey(page, "S");
  await menu(page, "project-save");
  await expect.poll(async () => (await macState(page)).saved.length).toEqual(1);
  await menu(page, "manage-media");
  const panel = page.getByRole("dialog", { name: "素材管理" });
  await expect(panel).toBeVisible();
  await expect.poll(() => last(page)).toMatchObject({ blocked: true });
  const during = await snapshot(page);
  await menu(page, "duplicate");
  await menu(page, "project-new");
  await menu(page, "project-open");
  expect(await snapshot(page)).toEqual(during);
  await page.keyboard.press("Escape");
  await expect.poll(() => last(page)).toMatchObject({ blocked: false });
  await menu(page, "import-script");
  await expect(page.getByRole("textbox", { name: "分镜内容" })).toBeFocused();
  await page.keyboard.press("Escape");
  await menu(page, "palette");
  await expect(page.getByRole("dialog", { name: "命令搜索" })).toBeVisible();
});

test("原生桥不可用时编辑器接回快捷键，窗口重载后只有一个监听器", async ({ page }) => {
  await launch(page, false);
  await title(page).fill("回退");
  await title(page).press("Enter");
  await expect.poll(() => last(page)).toMatchObject({ typing: false });
  await menu(page, "duplicate");
  expect((await snapshot(page)).names).toHaveLength(1);
  expect(await commandKey(page, "S")).toBe(true);
  await expect.poll(async () => (await macState(page)).saved.length).toBe(1);
  expect(await commandKey(page, "Z")).toBe(true);
  await expect(title(page)).toHaveValue("未命名工程");
  await page.evaluate(() => {
    (window as any).vediaMac.confirm = true;
  });
  expect(await commandKey(page, "N")).toBe(true);
  await expect.poll(async () => (await snapshot(page)).future).toBe(0);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => (window as any).vediaMac.listeners("vedia:menu")))
    .toBe(1);
});

test("更新菜单只发布尔状态，播放时钟与普通连续编辑不会逐帧触发 IPC", async ({ page }) => {
  await launch(page);
  await title(page).fill("第一笔");
  await expect.poll(() => last(page)).toMatchObject({ typing: true, canUndo: true });
  const n = (await macState(page)).contexts.length;
  await title(page).pressSequentially("ABCDE");
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    for (let i = 0; i < 100; i++) s.setPlayheadUs(10_000 * i);
  });
  const contexts = (await macState(page)).contexts;
  expect(contexts).toHaveLength(n);
  expect(contexts.every((c: any) => Object.values(c).every((v) => typeof v === "boolean"))).toBe(true);
});

test("菜单临时失联，等待解绑时的焦点变化会在恢复后重发", async ({ page }) => {
  await launch(page);
  await page.evaluate(() => {
    const w = window as any;
    const t = w.__TAURI_INTERNALS__;
    const invoke = t.invoke;
    let first = true;
    t.invoke = async (cmd: string, args: any) => {
      if (cmd === "edit_context" && first && args.attached) {
        first = false;
        throw Error("临时中断");
      }
      if (cmd === "edit_context" && !args.attached) {
        await new Promise((resolve) => (w.releaseDetach = resolve));
      }
      return invoke(cmd, args);
    };
  });
  await title(page).focus();
  await page.waitForFunction(() => !!(window as any).releaseDetach);
  await title(page).fill("等待期间");
  await title(page).press("Enter");
  await page.evaluate(() => (window as any).releaseDetach());
  await expect.poll(() => last(page)).toMatchObject({ typing: false, canUndo: true, attached: true });
  await menu(page, "undo");
  await expect(title(page)).toHaveValue("未命名工程");
});
