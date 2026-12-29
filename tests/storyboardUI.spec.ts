import { expect, test, type Page, type Locator } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function openSheet(page: Page) {
  await page.getByRole("button", { name: "工程管理", exact: true }).click();
  await page
    .getByRole("dialog", { name: "工程管理" })
    .getByRole("button", { name: "批量导分镜" })
    .click();
  const sheet = page.getByRole("dialog", { name: "批量导分镜" });
  await expect(sheet.getByLabel("分镜内容")).toBeFocused();
  return sheet;
}

async function openFile(sheet: Locator, text: string | Buffer, name = "分镜.csv") {
  const [picker] = await Promise.all([
    sheet.page().waitForEvent("filechooser"),
    sheet.getByRole("button", { name: "打开文件" }).click(),
  ]);
  expect(picker.isMultiple()).toBe(false);
  await picker.setFiles({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
}

function content(page: Page) {
  return page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    return s.project.episodes[0].scenes.flatMap((scene) =>
      scene.shots.map(
        ({ title, dialogue_text, picture_description, subtitle_enabled, fallback_duration_us }) => [
          scene.title,
          title,
          dialogue_text,
          picture_description,
          subtitle_enabled,
          fallback_duration_us,
        ],
      ),
    );
  });
}

test("从文件导入，逐镜核对，再读实际下载的 CSV，追加与撤销按批次生效", async ({ page }, info) => {
  await page.goto("/");
  const sheet = await openSheet(page);
  await openFile(
    sheet,
    '\ufeff画面描述,镜头,场次,台词,时长,字幕\r\n"站台，车窗",1,黎明,"Wait, ""please"".\r\n别走。",2.625,关\r\n远景,2,,好。,1,开',
  );
  await expect(sheet.getByRole("status")).toContainText("1 场 · 2 镜");
  await expect(sheet.getByRole("status")).toContainText("00:03.625");
  const preview = sheet.getByRole("region", { name: "分镜预览" });
  await preview.getByText("站台，车窗").click();
  const detail = sheet.getByRole("region", { name: "逐镜核对" });
  await expect(detail).toContainText('Wait, "please". 别走。');
  await expect(detail).toContainText("字幕关");
  await expect(detail).toContainText("00:02.625");
  await page.keyboard.press("ArrowDown");
  await expect(detail).toContainText("远景");
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  await preview.press("Enter");
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "返回分镜预览" }).click();
  await sheet.getByRole("button", { name: "导入分镜", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  const expected = [
    ["黎明", "1", 'Wait, "please".\n别走。', "站台，车窗", false, 2_625_000],
    ["黎明", "2", "好。", "远景", true, 1_000_000],
  ];
  expect(await content(page)).toEqual(expected);
  await page.getByRole("button", { name: "其他导出格式" }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByText("分镜表 CSV", { exact: true }).click(),
  ]);
  const path = info.outputPath("分镜清单.csv");
  await download.saveAs(path);
  await openSheet(page);
  await openFile(sheet, await readFile(path));
  await expect(sheet.getByRole("status")).toContainText("1 场 · 2 镜");
  await sheet.getByRole("button", { name: "追加分镜" }).click();
  await expect(sheet).toHaveCount(0);
  expect(await content(page)).toEqual([...expected, ...expected]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => content(page)).toEqual(expected);
});

test("无效文件不覆盖草稿，撤销载入恢复原文，同一份工程重新打开不会复用旧草稿", async ({ page }) => {
  await page.goto("/");
  const sheet = await openSheet(page);
  const input = sheet.getByLabel("分镜内容");
  await input.fill("原始草稿。");
  await expect(sheet.getByRole("status")).toContainText("1 场 · 1 镜");
  await openFile(sheet, "镜头,台词,时长\n01,等。,3\n02,走。,坏");
  await expect(sheet.getByRole("status")).toContainText("第 3 行");
  await expect(input).toHaveValue("原始草稿。");
  await expect(sheet.getByRole("button", { name: "导入分镜", exact: true })).toBeDisabled();
  await openFile(sheet, "镜头,台词\nA,你好\nB,再见");
  await expect(sheet.getByRole("status")).toContainText("1 场 · 2 镜");
  await sheet.getByRole("button", { name: "撤销载入" }).click();
  await expect(input).toHaveValue("原始草稿。");
  await page.keyboard.press("Escape");
  await openSheet(page);
  await expect(input).toHaveValue("原始草稿。");
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    s.loadProject(JSON.parse(JSON.stringify(s.project)), null);
  });
  await openSheet(page);
  await expect(input).toHaveValue("");
});

test("窄窗拖入文件，逐行台词保留标点，关闭时延迟的读取不能改写新窗口", async ({ page }) => {
  await page.goto("/");
  const sheet = await openSheet(page);
  await page.setViewportSize({ width: 360, height: 644 });
  const input = sheet.getByLabel("分镜内容");
  await input.evaluate((el) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(
      new File(["Wait, please.\n# 车站\n是吗？"], "对白.txt", { type: "text/plain" }),
    );
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  await expect(input).toHaveValue("Wait, please.\n# 车站\n是吗？");
  await sheet.getByLabel("分镜识别方式").selectOption("dialogue");
  await expect(sheet.getByRole("status")).toContainText("1 场 · 3 镜");
  await expect(sheet.getByRole("region")).toContainText("Wait, please.");
  await expect(sheet.getByRole("region")).toContainText("# 车站");
  await sheet.getByRole("button", { name: "核对第 3 镜" }).click();
  const details = sheet.getByRole("region", { name: "逐镜核对" });
  await expect(details).toContainText("是吗？");
  expect(await details.evaluate((el) => el.scrollWidth - el.clientWidth)).toEqual(0);
  await details.getByRole("button", { name: "返回分镜预览" }).click();
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name !== "迟到.csv") return read.call(this);
      return new Promise((resolve) => {
        (window as any).finishRead = () => resolve(read.call(this));
      });
    };
  });
  await openFile(sheet, "另一份台词", "迟到.csv");
  await expect(sheet.getByRole("status")).toContainText("正在打开");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.setViewportSize({ width: 1100, height: 700 });
  await openSheet(page);
  await input.fill("第二次输入。");
  await page.evaluate(() => (window as any).finishRead());
  await expect(sheet.getByRole("status")).toContainText("1 场 · 1 镜");
  await input.press("Control+Enter");
  await expect(sheet).toHaveCount(0);
  expect((await content(page))[0][2]).toBe("第二次输入。");
});
