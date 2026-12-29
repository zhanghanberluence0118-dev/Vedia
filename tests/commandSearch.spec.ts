import { test, expect, type Page } from "@playwright/test";
import {
  searchCommands,
  searchShots,
  shotMatch,
  searchPosition,
  type SearchCommand,
} from "../src/lib/commandSearch";
import { shortcutText } from "../src/lib/keys";
import type { AssembledShot } from "../src/types/vedia";

test("全角输入、英文关键词、快捷键和不同制式的相对位置使用同一时钟", () => {
  const rows: SearchCommand[] = [
    { command: "trim", label: "精修剪切点", aliases: "roll trim", group: "剪辑", keys: "T" },
    { command: "split", label: "分割镜头", aliases: "blade split", group: "剪辑", keys: "⌘B" },
    { command: "compare", label: "对照", aliases: "compare", group: "版本" },
  ];
  const search = (input: string, shortcuts = false) =>
    searchCommands(rows, input, ["compare"], shortcuts).map((r) => r.item.command);
  expect(search("")).toEqual(["compare", "trim", "split"]);
  expect(search("", true)).toEqual(["trim", "split"]);
  expect(search("剪辑　ＳＰＬＩＴ")).toEqual(["split"]);
  expect(search("ctrl + b")).toEqual(["split"]);
  expect(search("⌘B")).toEqual(["split"]);
  expect(shortcutText("⌥ ←")).toBe("Alt+←");
  expect(shortcutText("⇧⌘Z")).toBe("Ctrl+Shift+Z");
  expect(searchPosition("＠００：０３。２", "25", 0, 4000000)).toEqual({ time: 3200000 });
  expect(searchPosition("+5f", "25", 1000000, 4000000)).toEqual({ time: 1200000 });
  expect(searchPosition("00:01:00;02", "30000/1001", 0, 65000000)).toEqual({ time: 60060000 });
  expect(searchPosition("@00:01:00;01", "30000/1001", 0, 65000000)).toHaveProperty("error");
  expect(searchPosition("-3", "25", 1000000, 4000000)).toHaveProperty("error");
  expect(searchPosition("2:00", "25", 0, 4000000)).toHaveProperty("error");
  expect(searchPosition("添加 4 镜", "25", 0, 4000000)).toBe(null);
});

test("分镜编号依照本集顺序并限制缩略图数量，大工程仍可直达末镜", () => {
  const shots = Array.from(
    { length: 20000 },
    (_, i) =>
      ({
        shot_id: "s" + i,
        shot_number: 1,
        title: "镜头" + i,
        dialogue_text: "回到海上",
      }) as AssembledShot,
  );
  expect(searchShots(shots, "#").hits).toHaveLength(24);
  expect(searchShots(shots, "回到 海上").more).toBe(true);
  expect(searchShots(shots, "＃２００００").hits).toEqual([{ shot: shots[19999], number: 20000 }]);
  expect(searchShots(shots, "#0").hits).toEqual([]);
  expect(searchShots(shots, "#20001").hits).toEqual([]);
  expect(searchShots(shots, "镜头19999 海上").hits).toHaveLength(1);
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const palette = (page: Page) => page.getByRole("dialog", { name: "命令搜索", exact: true });
const field = (page: Page) => palette(page).getByRole("combobox");
async function open(page: Page) {
  await page.keyboard.press("Control+k");
  await expect(field(page)).toBeFocused();
}
async function load(page: Page) {
  await page.goto("/?example=late-tide");
  await expect(page.getByLabel("工程名称")).toHaveValue("晚潮");
}
async function action(page: Page, text: string) {
  await open(page);
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(palette(page)).toHaveCount(0);
}
async function state(page: Page) {
  return await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved module
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    const shots = assembleEpisode(s.project);
    return {
      title: shots.find((shot: AssembledShot) => shot.shot_id === s.selectedShotId)?.title,
      time: s.playheadUs,
      undo: s.undoStack.length,
      shots: shots.length,
    };
  });
}

test("按台词、编号和时间跳转，方向键只移动焦点，越界与中文组词不能误执行", async ({ page }) => {
  await load(page);
  const before = await state(page);
  await open(page);
  const input = field(page),
    dialog = palette(page);
  await input.fill("#");
  await expect(dialog.getByRole("option")).toHaveCount(4);
  await input.press("ArrowDown");
  const selected = dialog.getByRole("option", { selected: true });
  await expect(selected).toContainText("车窗倒影");
  await expect(input).toHaveAttribute("aria-activedescendant", (await selected.getAttribute("id"))!);
  expect(await state(page)).toEqual(before);
  await input.fill("还记得那扇窗");
  await expect(selected).toContainText("车窗倒影");
  await input.dispatchEvent("compositionstart");
  await input.press("Enter");
  await input.dispatchEvent("compositionend");
  await expect(dialog).toBeVisible();
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(await state(page)).toMatchObject({ title: "车窗倒影", time: 4000000, undo: 0 });
  await action(page, "+5f");
  expect(await state(page)).toMatchObject({ time: 4200000 });
  await action(page, "#04");
  expect(await state(page)).toMatchObject({ time: 12000000, title: "海边车站" });
  await action(page, "00:00.8");
  expect(await state(page)).toMatchObject({ time: 800000, title: "沿海列车" });
  await open(page);
  await input.fill("@999");
  await expect(dialog.getByRole("option")).toHaveCount(0);
  await expect(dialog.getByRole("status")).toContainText("超出");
  await input.press("Enter");
  await expect(dialog).toBeVisible();
  await input.press("Escape");
  expect(await state(page)).toEqual({ ...before, time: 800000 });
});

test("快捷键和命令共享分割与撤销，禁用状态、文件选择和嵌套窗口互不穿透", async ({ page }) => {
  await load(page);
  await open(page);
  await field(page).fill("split");
  const choice = palette(page).getByRole("option", { name: /分割镜头/ });
  await expect(choice).toHaveAttribute("aria-disabled", "true");
  await field(page).press("Enter");
  await expect(palette(page)).toBeVisible();
  await field(page).fill("@2");
  await field(page).press("Enter");
  await action(page, "blade");
  expect(await state(page)).toMatchObject({ shots: 5, undo: 1 });
  await page.keyboard.press("Control+z");
  expect(await state(page)).toMatchObject({ shots: 4, undo: 0 });
  await page.keyboard.press("Control+b");
  expect(await state(page)).toMatchObject({ shots: 5, undo: 1 });
  await action(page, "撤销");
  expect(await state(page)).toMatchObject({ shots: 4, undo: 0 });
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), action(page, "添加画面版本")]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles([]);
  await action(page, "MP4");
  const review = page.getByRole("dialog", { name: "出片检查" });
  await expect(review).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(palette(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(review).toHaveCount(0);
  await open(page);
  await expect(palette(page).getByRole("option").first()).toContainText("导出 WebM 或 MP4");
  await expect(palette(page).getByText("最近使用")).toBeVisible();
});

test("触发按钮、帮助视图、文本输入与窄窗面板能正确交还焦点", async ({ page }) => {
  await load(page);
  const trigger = button(page, "命令搜索");
  await trigger.focus();
  await trigger.press("Enter");
  await expect(field(page)).toBeFocused();
  await field(page).press("Escape");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Shift+/");
  const help = page.getByRole("dialog", { name: "键盘快捷键" });
  await expect(help).toBeVisible();
  await help.getByRole("combobox").fill("2");
  await expect(help.getByRole("option", { selected: true })).toContainText("全景");

  await help.getByRole("combobox").fill("Ctrl+B");
  await expect(help.getByRole("option", { selected: true })).toContainText("分割镜头");
  await page.keyboard.press("Escape");
  const name = page.getByLabel("工程名称");
  await name.focus();
  await name.press("Shift+/");
  await expect(help).toHaveCount(0);
  await name.press("Escape");
  await page.setViewportSize({ width: 390, height: 740 });
  await button(page, "更多操作").click();
  await page.getByRole("menuitem", { name: "命令搜索" }).click();
  await expect(field(page)).toBeFocused();
  await field(page).fill("台词与字幕");
  await field(page).press("Enter");
  await expect(page.getByLabel("查找台词")).toBeVisible();
  await action(page, "对比画面");
  await expect(page.getByRole("dialog", { name: "版本对照" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "检查器" })).toBeVisible();
  await action(page, "查找分镜");
  await expect(page.getByLabel("查找分镜")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

test("使用键盘或命令切换到同一画面版本，一次撤销即可返回", async ({ page }) => {
  await load(page);
  await action(page, "全景");
  const current = page.getByRole("button", { name: /^当前 全景/ }).first();
  await expect(current).toBeVisible();
  await page.keyboard.press("1");
  await expect(current).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(current).toBeVisible();
  await page.keyboard.press("Control+z");
  expect(await state(page)).toMatchObject({ time: 0, undo: 0, shots: 4 });
});

test("命令搜索与 G 共用时间码规则，非整帧片尾、全角和负号可往返", async ({ page }) => {
  const end = 3_000_233;
  await page.goto("/");
  await page.evaluate(async (end) => {
    // @ts-expect-error Browser-resolved module
    const { blankProject, useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = blankProject();
    p.settings.fps = "30000/1001";
    p.episodes[0].scenes[0].shots[0].fallback_duration_us = end;
    store.getState().loadProject(p, null);
  }, end);
  await action(page, "＠００：０３。０００");
  expect(await state(page)).toMatchObject({ time: end });
  await open(page);
  await field(page).fill("@²");
  await expect(palette(page).getByRole("option")).toHaveCount(0);
  await field(page).press("Enter");
  await expect(field(page)).toBeFocused();
  await field(page).fill("−２Ｆ");
  await field(page).press("Enter");
  expect(await state(page)).toMatchObject({ time: 2_936_267 });
  await page.keyboard.press("g");
  const time = page.getByLabel("目标时间码");
  await time.fill("00:03.000");
  await time.press("Enter");
  expect(await state(page)).toMatchObject({ time: end });
});

test("可按不同平台的键名和符号搜索，不混淆修改键或单键", () => {
  const rows: SearchCommand[] = [
    { command: "split", label: "分割镜头", aliases: "blade split", group: "剪辑", keys: "⌘B" },
    { command: "join", label: "合并连续片段", aliases: "join", group: "剪辑", keys: "⇧⌘B" },
    {
      command: "play-marked",
      label: "循环播放标记区间",
      aliases: "loop",
      group: "播放",
      keys: "⇧空格",
    },
    { command: "remove", label: "删除所选镜头", aliases: "delete", group: "剪辑", keys: "Delete" },
    { command: "ripple", label: "波纹删除区间", aliases: "ripple", group: "剪辑", keys: "⇧Delete" },
    {
      command: "toggle-timeline",
      label: "显示时间线",
      aliases: "timeline",
      group: "工作区",
      keys: "⌥⌘3",
    },
    { command: "shortcuts", label: "键盘快捷键", aliases: "keyboard", group: "工作区", keys: "?" },
  ];
  const lookup = (value: string) => searchCommands(rows, value, [], true)[0]?.item.command;
  for (const chord of [
    "⌘⇧B",
    "Cmd Shift B",
    "Ctrl+Shift+B",
    "Shift-Control-B",
    "ＣＯＭＭＡＮＤ＋ＳＨＩＦＴ＋ｂ",
  ])
    expect(lookup(chord)).toBe("join");
  for (const chord of ["command+b", "CTRL B", "⌘ b"]) expect(lookup(chord)).toBe("split");
  for (const chord of ["alt+ctrl+3", "Option Cmd 3", "⌘⌥3"])
    expect(lookup(chord)).toBe("toggle-timeline");
  expect(lookup("Shift+Space")).toBe("play-marked");
  expect(lookup("⇧Backspace")).toBe("ripple");
  expect(lookup("退格")).toBe("remove");
  expect(lookup("Shift+/")).toBe("shortcuts");
  expect(lookup("Ctrl+Cmd+B")).toBeUndefined();
  expect(lookup("Cmd+Option+B")).toBeUndefined();
});

test("拼音、首字母和中英文按键能定位同一动作，短词保留精确单键优先", async ({ page }) => {
  await load(page);
  await open(page);
  const input = field(page);
  const active = palette(page).getByRole("option", { selected: true });
  for (const [query, label] of [
    ["fg", "分割镜头"],
    ["Ｆｅｎ　Ｇｅ", "分割镜头"],
    ["dc", "导出 WebM 或 MP4"],
    ["dczm", "导出字幕"],
    ["daochu", "导出 WebM 或 MP4"],
    ["tyt", "监听混音器"],
    ["tiao yin tai", "监听混音器"],
    ["调音台", "监听混音器"],
    ["jjfa", "管理剪辑版本"],
    ["剪辑方案", "管理剪辑版本"],
    ["sp", "审片工作区"],
    ["xp", "选片工作区"],
    ["pei yue", "添加配乐"],
    ["s", "切换吸附"],
    ["g", "跳转时间码"],
    ["chongzuo", "重做"],
    ["kuaijiejian", "查看键盘快捷键"],
  ]) {
    await input.fill(query);
    await expect(active, query).toContainText(label);
  }
  await input.press("Enter");
  const help = page.getByRole("dialog", { name: "键盘快捷键" });
  const keys = help.getByRole("combobox");
  await keys.fill("cmd k");
  await expect(help.getByRole("option", { selected: true })).toContainText("命令搜索");
  await keys.press("Enter");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await input.fill("dc");
  await input.press("Enter");
  await expect(page.getByRole("dialog", { name: "出片检查" })).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await state(page)).toMatchObject({ time: 0, undo: 0, shots: 4 });
});

test("匹配提示保留原片名写法和完整字形，按序号搜索时不标记数字", () => {
  const row = "🎬Ｖｅｄｉａ：oﬃce café e\u0301 👩‍🔬 回到了车站";
  for (const [key, expected] of [
    ["vEdia", "Ｖｅｄｉａ"],
    ["offic", "oﬃc"],
    ["office", "oﬃce"],
    ["#ＶＥＤＩＡ", "Ｖｅｄｉａ"],
    ["é 👩", "👩‍🔬"],
    ["＃站 回到了", "回到了"],
  ]) {
    const match = shotMatch(row, key)!;
    expect(match.hit, key).toBe(expected);
    expect(match.before + match.hit + match.after).toBe(row);
  }
  expect(shotMatch("e\u0301cole", "é")?.hit).toBe("e\u0301");
  expect(shotMatch("第 02 镜", "#02")).toBeNull();
  expect(shotMatch(row, "未命中")).toBeNull();
});

test("窄窗也能看见长片名和多行台词末尾的命中词，不改变镜号与跳转", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("工程名称")).toBeVisible();
  await page.evaluate(async () => {
    // @ts-expect-error Browser-resolved module
    const { blankProject, useWorkbenchStore: store } = await import("/src/store/useWorkbenchStore.ts");
    const p = blankProject();
    const shots = p.episodes[0].scenes[0].shots;
    shots.push({
      ...shots[0],
      id: "station",
      number: 2,
      title: "来自海边的故事".repeat(30) + "海边车站",
      dialogue_text: "车窗里看不清的身影。\n".repeat(60) + "只剩下那扇窗。",
    });
    store.getState().loadProject(p, null);
  });
  await open(page);
  await field(page).fill("车站 那扇窗");
  const option = palette(page).getByRole("option", { selected: true });
  await expect(option).toContainText("02");
  await expect(option.locator("mark")).toHaveText(["车站", "那扇窗"]);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 680 });
    await expect(option.locator("mark").first()).toBeInViewport({ ratio: 0.98 });
    await expect(option.locator("mark").last()).toBeInViewport({ ratio: 0.98 });
    const rect = await option.boundingBox();
    expect(rect!.height).toBeLessThan(64);
    expect(await option.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await field(page).press("Enter");
  expect(await state(page)).toMatchObject({ time: 3_000_000, undo: 0 });
});
