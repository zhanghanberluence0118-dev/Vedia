import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { parseBrowserStoryboard, renderBrowserDocument } from "../src/lib/browserDocuments";
import { safeStem } from "../src/lib/browserFiles";
import { blankProject } from "../src/store/useWorkbenchStore";
import type { Asset, ReviewMark, Take } from "../src/types/vedia";

function example() {
  const project = blankProject();
  project.name = "夜雨/站台";
  const ep = project.episodes[0];
  ep.title = "+一集";
  const scene = ep.scenes[0];
  scene.title = " @夜雨 ";
  const raw = (id: string, kind: "video" | "audio", file_name: string): Asset => ({
    id,
    kind,
    file_name,
    source_path: "blob:local-" + id,
    thumbnail_path: null,
    width: null,
    height: null,
    has_audio: kind === "audio",
    duration_us: 4_000_000,
  });
  project.assets = [raw("v", "video", " -雨.mp4"), raw("a", "audio", " @声.wav")];
  const take = (
    asset_id: string,
    id: string,
    trim_in_us: number,
    trim_out_us: number,
    note: string,
  ): Take => ({
    id,
    asset_id,
    trim_in_us,
    trim_out_us,
    note,
    label: id,
    rating: "normal",
    volume: 1,
    created_at: project.created_at,
  });
  const [first] = scene.shots;
  const second = {
    ...first,
    id: "B",
    number: 2,
    title: "B",
    dialogue_text: "跳过",
    subtitle_enabled: false,
  };
  const third = {
    ...first,
    id: "C",
    number: 3,
    title: "C",
    dialogue_text: "再见",
    fallback_duration_us: 3_600_000_500,
  };
  first.title = "=1+1";
  first.picture_description = '雨夜, "重逢"';
  first.dialogue_text = " 第一句 \r\n  \r\n 第二句 ";
  first.picture_takes = [take("v", "p", 200_000, 1_434_999, " +补拍")];
  first.active_picture_id = "p";
  first.voice_takes = [take("a", "s", 100_000, 2_300_999, "=1,2")];
  first.active_voice_id = "s";
  const mark = (id: string, offset_us: number, values: Partial<ReviewMark> = {}): ReviewMark => ({
    id,
    offset_us,
    category: "接戏",
    text: id,
    picture_id: "p",
    voice_id: "s",
    picture_in_us: 200_000,
    voice_in_us: 100_000,
    redo: true,
    resolved: false,
    ...values,
  });
  first.review_marks = [
    mark("原声", 650_000),
    mark("已解决", 120_000, { resolved: true }),
    mark("已换画面", 500_000, { picture_id: "旧" }),
    mark("已换配音", 500_000, { voice_id: "旧" }),
    mark("移动", 600_000, { voice_in_us: 0 }),
    mark("普通", 500, { redo: false }),
    mark("=片头", 20_000, { picture_in_us: 0, category: " @补拍" }),
    mark("片尾", 1_800_000),
  ];
  second.voice_takes = [take("a", "t", 100_000, 2_500_999, "")];
  second.active_voice_id = "t";
  second.review_marks = [
    mark("只有配音", 10_000, { picture_id: null, voice_id: "t", voice_in_us: 120_000 }),
  ];
  scene.shots.push(second, third);
  project.episodes.unshift({ ...ep, id: "inactive", title: "其他集", scenes: [] });
  return project;
}

// Exact desktop bytes from documents::export_document for the project above.
const dialogue = '"第一句 \r\n  \r\n 第二句"';
const description = '"雨夜, ""重逢"""';
const prefix = "'+一集,'@夜雨,'=1+1,";
const suffix = ",'-雨.mp4,'@声.wav," + description + "," + dialogue;
const golden = {
  srt: "1\n00:00:00,000 --> 00:00:01,234\n第一句\n第二句\n\n2\n00:00:03,635 --> 01:00:03,636\n再见\n\n",
  csv: [
    "\ufeff场次,镜头,入点,出点,画面描述,台词,字幕,选用画面,画面备注,选用配音,配音备注",
    '\'@夜雨,\'=1+1,"00:00:00,000","00:00:01,234",' +
      description +
      "," +
      dialogue +
      ",开,'-雨.mp4,'+补拍,'@声.wav,\"'=1,2\"",
    '\'@夜雨,B,"00:00:01,234","00:00:03,635",,跳过,关,,,\'@声.wav,',
    '\'@夜雨,C,"00:00:03,635","01:00:03,636",,再见,开,,,,',
    "",
  ].join("\n"),
  retakes: [
    "\ufeff集,场次,镜头,本集参考时间,复核状态,问题类型,补镜要求,当前画面,当前配音,画面描述,台词",
    prefix + "\"00:00:00,000\",待复核 · 原位置已裁掉,'@补拍,'=片头" + suffix,
    prefix + '"00:00:00,500",待复核 · 画面已更换,接戏,已换画面' + suffix,
    prefix + '"00:00:00,500",待复核 · 配音已更换,接戏,已换配音' + suffix,
    prefix + '"00:00:00,600",待复核 · 配音位置已变,接戏,移动' + suffix,
    prefix + '"00:00:00,650",待补镜,接戏,原声' + suffix,
    prefix + '"00:00:01,234",待复核 · 原位置已裁掉,接戏,片尾' + suffix,
    "'+一集,'@夜雨,B,\"00:00:01,264\",待补镜,接戏,只有配音,,'@声.wav,,跳过",
    "",
  ].join("\n"),
};

test("同一份分镜混合 Markdown、TSV、CSV 和逐行台词，空列及场次分组与桌面一致", () => {
  const text = [
    "\ufeff\ufeff场次\t镜头\t画面描述\t台词",
    "雨天\tA\t街道\t",
    "\tB\t门口\t等等，别走。",
    '雨天,C,室内,"Wait, ""please""",now',
    "## 站台",
    "| 场景 | 镜号 | 画面 | 旁白 |",
    "| :--- | :---: | --- | ---: |",
    "| | 远景 | 亮灯 | |",
    "车到了。",
    "长椅,坐下",
    "中景\t车窗\t等一下。",
    "雨天,,,镜头回到原地。",
    ",,,",
    "\t\t\t",
  ].join("\r\n");
  const scenes = parseBrowserStoryboard(text);
  expect(scenes.map((sc) => [sc.number, sc.title])).toEqual([
    [1, "雨天"],
    [2, "站台"],
    [3, "雨天"],
  ]);
  const shots = scenes.flatMap((sc) => sc.shots);
  expect(
    shots.map((s) => [s.number, s.title, s.picture_description, s.dialogue_text, s.subtitle_enabled]),
  ).toEqual([
    [1, "A", "街道", "", false],
    [2, "B", "门口", "等等，别走。", true],
    [3, "C", "室内", 'Wait, "please",now', true],
    [1, "远景", "亮灯", "", false],
    [2, "镜头 2", "", "车到了。", true],
    [3, "镜头 3", "长椅", "坐下", true],
    [4, "中景", "车窗", "等一下。", true],
    [1, "镜头 1", "", "镜头回到原地。", true],
  ]);
  expect(new Set([...scenes, ...shots].map((item) => item.id)).size).toBe(11);
  for (const shot of shots)
    expect(shot).toMatchObject({
      fallback_duration_us: 3_000_000,
      picture_takes: [],
      voice_takes: [],
      active_picture_id: null,
      active_voice_id: null,
    });
  expect(parseBrowserStoryboard("# 标题\n|---|---|\n场次,对白\n  ")).toEqual([]);
});

test("清单和字幕与桌面导出的字节一致，包括 BOM、公式、换行、毫秒精度和补镜排序", async () => {
  const project = example();
  const before = structuredClone(project);
  for (const kind of ["csv", "srt", "retakes"] as const) {
    const blob = renderBrowserDocument(project, kind);
    expect(Buffer.from(await blob.arrayBuffer()).toString("utf8"), kind).toBe(golden[kind]);
  }
  expect(project).toEqual(before);
});

test("空集、空字幕、已处理的补镜均不生成空文件", () => {
  const project = blankProject();
  const scene = project.episodes[0].scenes[0];
  const shot = scene.shots[0];
  shot.dialogue_text = " \n\r\t ";
  expect(() => renderBrowserDocument(project, "srt")).toThrow("本集没有启用字幕的非空台词。");
  shot.dialogue_text = "隐藏的台词";
  shot.subtitle_enabled = false;
  expect(() => renderBrowserDocument(project, "srt")).toThrow(/非空台词/);
  shot.review_marks = example().episodes[1].scenes[0].shots[0].review_marks?.filter(
    (m) => m.resolved || !m.redo,
  );
  expect(() => renderBrowserDocument(project, "retakes")).toThrow("本集没有待补镜的批注。");
  scene.shots = [];
  for (const kind of ["csv", "srt", "retakes"] as const)
    expect(() => renderBrowserDocument(project, kind)).toThrow("本集没有镜头。");
});

test("本地下载保留中文和扩展名空间，清除路径、双向控制字符和保留名称", () => {
  expect(safeStem(" .. 夜/班:车\\站\u202E. ")).toBe("夜_班_车_站_");
  expect(safeStem("CON")).toBe("_CON");
  expect(safeStem("lpt9.mp4")).toBe("_lpt9.mp4");
  expect(safeStem(" . . ")).toBe("未命名");
  const name = safeStem("夜🌧".repeat(1000));
  expect(Buffer.byteLength(name, "utf8")).toBeLessThanOrEqual(180);
  expect(Buffer.from(name, "utf8").toString("utf8")).toBe(name);
});

test("离线浏览器实际下载三类文档，文件名和每个字节都正确", async ({ page }, info) => {
  await page.route("**/documents-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<button>csv</button><button>srt</button><button>retakes</button>",
    }),
  );
  await page.goto("/documents-test");
  await page.evaluate(async (project) => {
    const { exportDocumentDialog } = await import("/src/lib/api.ts");
    await Promise.all([import("/src/lib/browserFiles.ts"), import("/src/lib/browserDocuments.ts")]);
    for (const button of document.querySelectorAll("button")) {
      button.onclick = async () => {
        const file = await exportDocumentDialog(
          project,
          button.textContent as "csv" | "srt" | "retakes",
        );
        button.dataset.file = file ?? "";
      };
    }
  }, example());
  await page.context().setOffline(true);
  const suffix = { csv: "分镜清单.csv", srt: "字幕.srt", retakes: "补镜清单.csv" };
  for (const kind of ["csv", "srt", "retakes"] as const) {
    const button = page.getByRole("button", { name: kind, exact: true });
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    const name = "夜雨_站台 - +一集 - " + suffix[kind];
    expect(download.suggestedFilename()).toBe(name);
    await expect(button).toHaveAttribute("data-file", name);
    const path = info.outputPath(name);
    await download.saveAs(path);
    expect(await readFile(path, "utf8")).toBe(golden[kind]);
    await expect(page.locator("a[download]")).toHaveCount(0);
  }
});

test("下载受阻或启动后按时释放临时链接，保留原工程的素材地址", async ({ page }) => {
  await page.route("**/download-test", (route) =>
    route.fulfill({ contentType: "text/html", body: "<main></main>" }),
  );
  await page.clock.install();
  await page.goto("/download-test");
  const created = await page.evaluate(async () => {
    const { downloadBlob } = await import("/src/lib/browserFiles.ts");
    const bytes = new Blob(["文件"]);
    const source = URL.createObjectURL(bytes);
    const started: string[] = [];
    const released: string[] = [];
    Object.assign(window, { released });
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url: string) => {
      released.push(url);
      revoke(url);
    };
    const click = HTMLAnchorElement.prototype.click;
    try {
      HTMLAnchorElement.prototype.click = function () {
        started.push(this.href);
        if (started.length === 2) throw new Error("blocked");
      };
      downloadBlob(bytes, "一.csv");
      try {
        downloadBlob(bytes, "二.csv");
        throw new Error("Missing download error");
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "blocked") throw error;
      }
    } finally {
      HTMLAnchorElement.prototype.click = click;
    }
    return { source, started };
  });
  const released = () => page.evaluate(() => (window as any).released);
  await expect(page.locator("a[download]")).toHaveCount(0);
  expect(await released()).toEqual([created.started[1]]);
  await page.clock.fastForward(61000);
  expect(await released()).toEqual([created.started[1], created.started[0]]);
  await page.evaluate((url) => URL.revokeObjectURL(url), created.source);
});
