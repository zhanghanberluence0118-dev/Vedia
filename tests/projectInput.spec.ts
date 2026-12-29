import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unpackPortable } from "../src/lib/portable";
import { blankProject } from "../src/store/useWorkbenchStore";

async function rename(page: Page, label: string, value: string) {
  await page.getByTitle(label, { exact: true }).first().click();
  const field = page.getByRole("textbox", { name: label });
  await field.fill(value);
  await expect(field).toBeFocused();
  return field;
}
async function download(page: Page, path: string) {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.keyboard.press("Control+s")]);
  await dl.saveAs(path);
  return (await unpackPortable(new Blob([await readFile(path)]))).project;
}

test("不切焦点直接保存分集和场次改名，下载清单反映新值；Esc 仍放弃局部输入", async ({ page }, info) => {
  await page.goto("/");
  const field = await rename(page, "重命名场次", "镜面反射");
  expect(
    await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
  ).toBe(true);
  const first = await download(page, info.outputPath("scene.vedia.zip"));
  expect(first.episodes[0].scenes[0].title).toBe("镜面反射");
  await expect(field).toHaveCount(0);
  await rename(page, "重命名本集", "延误的航班");
  const next = await download(page, info.outputPath("episode.vedia.zip"));
  expect(next.episodes[0].title).toBe("延误的航班");
  await rename(page, "重命名场次", "放弃的名称");
  await field.press("Escape");
  await expect(page.getByTitle("重命名场次")).toContainText("镜面反射");
});

test("选字中保存不读取半成品，中文确认后写入下载文件", async ({ page }, info) => {
  await page.goto("/");
  const field = await rename(page, "重命名本集", "深夜候选");
  let attempts = 0;
  page.on("download", () => attempts++);
  await field.dispatchEvent("compositionstart", { data: "候" });
  await field.press("Control+s");
  await expect(page.getByText("请先确认正在输入的文字。")).toBeVisible();
  await expect(field).toBeFocused();
  expect(attempts).toBe(0);
  await field.fill("深夜候车");
  await field.dispatchEvent("compositionend", { data: "候车" });
  const next = await download(page, info.outputPath("input.vedia.zip"));
  expect(next.episodes[0].title).toBe("深夜候车");
  expect(attempts).toBe(1);
});

async function drop(page: Page, names: string[], text: string, overShot = false) {
  return page.evaluate(
    ({ names, text, overShot }) => {
      const transfer = new DataTransfer();
      for (const name of names)
        transfer.items.add(new File([text], name, { type: "application/json" }));
      const el = overShot ? document.querySelector("[data-shot-drop]")! : document.body;
      const send = (type: string) =>
        !el.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
        );
      return [send("dragover"), send("drop")];
    },
    { names, text, overShot },
  );
}
test("拖入工程可落在工作台或镜头上，混选、格式错误、拒绝替换和弹窗内拖入都不改工程", async ({
  page,
}) => {
  await page.goto("/");
  const title = page.getByRole("textbox", { name: "工程名称" });
  await expect(title).toHaveValue("未命名工程");
  const project = blankProject();
  project.name = "测试读回";
  const json = JSON.stringify(project);
  expect(await drop(page, ["清单.vedia.json"], json)).toEqual([true, true]);
  await expect(title).toHaveValue(project.name);
  await title.fill("尚未保存");
  await title.press("Enter");
  await drop(page, ["清单.vedia.json", "媒体.mov"], json, true);
  await expect(page.getByText(/一次只能打开一份工程/)).toBeVisible();
  await expect(title).toHaveValue("尚未保存");
  await drop(page, ["错误.vedia"], "broken", true);
  await expect(page.getByText(/打开失败/)).toBeVisible();
  await expect(title).toHaveValue("尚未保存");
  let prompts = 0;
  page.on("dialog", async (dialog) => {
    prompts++;
    if (prompts === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await drop(page, ["清单.vedia"], json, true);
  await expect.poll(() => prompts).toBe(1);
  await expect(title).toHaveValue("尚未保存");
  await page.getByRole("button", { name: "工程管理" }).click();
  await drop(page, ["清单.vedia"], json);
  await page.keyboard.press("Escape");
  await expect(title).toHaveValue("尚未保存");
  await drop(page, ["清单.VEDIA.JSON"], json, true);
  await expect(title).toHaveValue(project.name);
  expect(prompts).toBe(2);
});

test("实际下载的便携包能拖回浏览器，保留关联素材和未选用版本", async ({ page }, info) => {
  await page.goto("/");
  const photo = await readFile("public/samples/late-tide/media/still1.png");
  await page.getByRole("button", { name: "导入画面", exact: true }).first().waitFor();
  const [pick] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "导入画面", exact: true }).first().click(),
  ]);
  await pick.setFiles(
    ["甲.png", "乙.png"].map((name) => ({ name, mimeType: "image/png", buffer: photo })),
  );
  const count = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
      const s = useWorkbenchStore.getState();
      return [
        s.project.assets.length,
        s.project.episodes[0].scenes[0].shots[0].picture_takes.length,
        s.project.assets.every((a) => a.source_path.startsWith("blob:")),
        s.undoStack.length,
      ];
    });
  await expect.poll(count).toEqual([2, 2, true, 1]);
  const path = info.outputPath("两个画面.vedia.zip");
  const before = await download(page, path);
  await page.getByRole("button", { name: "已收到文件" }).click();
  await page.reload();
  await expect.poll(count).toEqual([0, 0, true, 0]);
  await page.evaluate(
    (b64) => {
      const dt = new DataTransfer();
      dt.items.add(
        new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "工程.vedia.zip", {
          type: "application/zip",
        }),
      );
      document.body.dispatchEvent(
        new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }),
      );
    },
    (await readFile(path)).toString("base64"),
  );
  await expect.poll(count).toEqual([2, 2, true, 0]);
  const after = await download(page, info.outputPath("重存.vedia.zip"));
  expect(after.episodes).toEqual(before.episodes);
});
