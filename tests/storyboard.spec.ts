import { expect, test } from "@playwright/test";
import { parseBrowserStoryboard, renderBrowserDocument } from "../src/lib/browserDocuments";
import { parseScript, readScriptFile } from "../src/lib/storyboard";
import { blankProject } from "../src/store/useWorkbenchStore";

test("逐个字段回读 Vedia 的实际清单，保留引号、换行、字幕、毫秒时长与空对白", async () => {
  const project = blankProject();
  const ep = project.episodes[0];
  const scene = ep.scenes[0];
  const shot = scene.shots[0];
  scene.title = "港口, 黄昏";
  shot.title = "01";
  shot.fallback_duration_us = 2_175_000;
  shot.dialogue_text = 'Hey, "wait".\n等一下。';
  shot.picture_description = '风吹过，"铁轨"\n灯亮。';
  shot.subtitle_enabled = false;
  scene.shots.push({
    ...shot,
    number: 2,
    id: "b",
    dialogue_text: "",
    title: "02",
    fallback_duration_us: 1_360_000,
    subtitle_enabled: true,
  });
  const csv = await renderBrowserDocument(project, "csv").text();
  const { scenes, count, duration, notices } = await parseScript(csv, "auto");
  expect(count).toBe(2);
  expect(duration).toBe(3_535_000);
  expect(notices).toEqual([]);
  expect(scenes[0].title).toBe(scene.title);
  expect(scenes[0].id).not.toBe(scene.id);
  const withoutIds = (item: typeof shot) => ({
    title: item.title,
    number: item.number,
    picture: item.picture_description,
    dialogue: item.dialogue_text,
    subtitles: item.subtitle_enabled,
    duration: item.fallback_duration_us,
  });
  expect(scenes[0].shots.map(withoutIds)).toEqual(scene.shots.map(withoutIds));
  ep.scenes = scenes;
  expect(await renderBrowserDocument(project, "csv").text()).toBe(csv);
});

test("乱序中英表头、行内分隔符、带 BOM 的 Excel 文本和 Markdown 分组", async () => {
  const str =
    '\ufeffDialogue\tShot ID\tScene\tDuration (s)\tSubtitles\tPicture description\t备注\r\n"3, 2\t1"\tA\t码头\t1.125\toff\t船\t自制\r\n"雨中\n灯下"\tB\t\t2.5s\t是\t人\t';
  const { scenes, count, notices, duration } = await parseScript(str, "auto");
  expect(count).toBe(2);
  expect(scenes.length).toBe(1);
  expect(scenes[0].shots[0]).toMatchObject({
    title: "A",
    dialogue_text: "3, 2\t1",
    picture_description: "船",
    subtitle_enabled: false,
  });
  expect(scenes[0].shots[1]).toMatchObject({
    title: "B",
    dialogue_text: "雨中\n灯下",
    subtitle_enabled: true,
  });
  expect(duration).toBe(3_625_000);
  expect(notices.join("")).toContain("未识别");
  const md = await parseScript(
    "| 台词 | 时长（秒） | 镜号 | 画面 |\n| :---: | --- | --- | --- |\n## 清晨\n| 车\\|窗 | 1.27 秒 | A3 | 清晨 |",
    "auto",
  );
  expect(md.scenes[0]).toMatchObject({
    title: "清晨",
    shots: [{ title: "A3", dialogue_text: "车|窗", fallback_duration_us: 1_270_000 }],
  });
});

test("入出点只采用时长，空镜下限及媒体列都有明确提醒", async () => {
  const { duration, notices, scenes } = await parseScript(
    '镜头,入点,出点,字幕,台词,选用画面\n3,"00:00:08,500","00:00:08,625",关,快,船.mp4\n4,8.625,10.0,开,我来了,',
    "auto",
  );
  expect(duration).toBe(1_875_000);
  expect(notices).toHaveLength(3);
  expect(scenes[0].shots[0]).toMatchObject({
    fallback_duration_us: 125_000,
    picture_takes: [],
    active_picture_id: null,
  });
});

test("保留旧版混排剧本与未命名首行，逐行台词模式不拆逗号和井号", async () => {
  const input =
    "场次\t镜头\t画面描述\t台词\n站台\t1\t画面\tHello\n站台,2,雨,你来了\n# 终点\n| 场景 | 镜号 | 画面 | 旁白 |\n| | 远景 | 亮灯 | |\n到了";
  const old = parseBrowserStoryboard(input);
  const { scenes } = await parseScript(input, "auto");
  expect(scenes.map((s) => s.title)).toEqual(old.map((s) => s.title));
  expect(scenes.flatMap((s) => s.shots.map((sh) => sh.dialogue_text))).toEqual([
    "Hello",
    "你来了",
    "",
    "到了",
  ]);
  expect((await parseScript("站台,01,画面,台词\n雨,02,风,来了", "auto")).count).toBe(2);
  const text = '# 留住标题\nWait, please!\n\n"Next"\n\tA\tB';
  const single = await parseScript(text, "dialogue");
  expect(single.scenes[0].shots.map((s) => s.dialogue_text)).toEqual([
    "# 留住标题",
    "Wait, please!",
    '"Next"',
    "A\tB",
  ]);
});

test("错误指向物理行，重复表头、时间歧义和损坏的引号不生成半份工程", async () => {
  for (const [text, error] of [
    ["镜头,台词,对白\n1,好,坏", "第 1 行，表头"],
    ['镜头,台词,时长\n1,"你好\n现在",1.5\n2,走,wrong', "第 4 行"],
    ["镜头,台词,时长\n1,来,0", "时长须大于零"],
    ["镜头,台词,时长\n1,来,01:60", "分、秒"],
    ["镜头,台词,入点,出点\n1,来,3,2", "出点须晚于入点"],
    ["镜头,台词,入点,出点\n1,来,,3", "同时填写入点"],
    ["镜头,台词,入点,出点,时长\n1,来,2,3,2", "不一致"],
    ['镜头,台词\n1,"Wait, now', "第 2 行，双引号没有闭合"],
    ["镜头,台词,字幕\n1,走,未知", "字幕开关"],
    ["镜头,台词\n1,Wait, please", "列数多于表头"],
    ["\0", "纯文本"],
  ])
    await expect(parseScript(text, "auto")).rejects.toThrow(error);
});

test("分镜文件支持 UTF-8 和带 BOM 的 UTF-16，拒绝超限、二进制和损坏编码", async () => {
  const text = "星期二，午后";
  expect(await readScriptFile(new File([text], "表格.TXT"))).toBe(text);
  const le = Buffer.from("\ufeff" + text, "utf16le");
  expect(await readScriptFile(new File([le], "分镜.tsv"))).toBe(text);
  expect(await readScriptFile(new File([le.swap16()], "分镜.txt"))).toBe(text);
  await expect(readScriptFile(new File([new Uint8Array([255, 255])], "表格.csv"))).rejects.toThrow(
    "编码",
  );
  await expect(readScriptFile(new File(["OK"], "表格.xlsx"))).rejects.toThrow("CSV");
  await expect(
    readScriptFile(new File([new Uint8Array(4 * 1024 * 1024 + 1)], "表格.csv")),
  ).rejects.toThrow("4 MB");
});
