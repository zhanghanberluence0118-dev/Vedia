import { test, expect, type Page } from "@playwright/test";
import { openThreeShots } from "./episode";

async function review(page: Page) {
  await openThreeShots(page);
  const source = await page.evaluate(async () => {
    const { useWorkbenchStore, assembleEpisode } = await import("/src/store/useWorkbenchStore.ts");
    const { subtitles } = await import("/src/lib/browserDocuments.ts");
    const marks = { startUs: 1200000, endUs: 7800000 };
    useWorkbenchStore.setState({ marks });
    const shots = assembleEpisode(useWorkbenchStore.getState().project);
    const script = await subtitles(shots, marks).text();
    return {
      script: shots.reduce((s, i, k) => s.replace(i.dialogue_text, "外校稿 " + (k + 1)), script),
      old: shots.map((i) => i.dialogue_text),
    };
  });
  await page.getByRole("button", { name: "字幕校对", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "字幕校对" });
  await panel.getByRole("button", { name: "回填 SRT" }).click();
  return { dialog: page.getByRole("dialog", { name: "回填 SRT" }), panel, ...source };
}

test("粘贴选段校对稿显式指定相对时钟，边缘手动确认，整批撤销", async ({ page }) => {
  const { dialog, panel, script, old } = await review(page);
  expect(script).toContain("00:00:01,800 --> 00:00:04,800");
  const field = dialog.getByLabel("粘贴 SRT");
  await expect(field).toBeFocused();
  await field.fill(script);
  await field.press("Control+Enter");
  await expect(dialog.getByRole("button", { name: "跳过 3" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: /回填所选/ })).toBeDisabled();
  await dialog.getByText("返回编辑").click();
  await expect(field).toHaveValue(script.replaceAll("\r\n", "\n"));
  await dialog.getByRole("button", { name: "按选段回填" }).click();
  await dialog.getByText("预览对齐").click();
  await expect(dialog.getByText(/整镜台词/)).toHaveCount(2);
  const pick = (n: number) => dialog.getByLabel("回填第" + n + "条");
  await expect(pick(1)).not.toBeChecked();
  await expect(pick(2)).toBeChecked();
  await expect(pick(3)).not.toBeChecked();
  await pick(3).check();
  await dialog.getByText("回填所选 2 镜").click();
  const texts = [1, 2, 3].map((n) => panel.getByLabel("第" + n + "镜台词"));
  await expect(texts[0]).toHaveValue(old[0]);
  await expect(texts[1]).toHaveValue("外校稿 2");
  await expect(texts[2]).toHaveValue("外校稿 3");
  await page.keyboard.press("Control+z");
  for (const [i, line] of texts.entries()) await expect(line).toHaveValue(old[i]);
});

test("拖入校对稿，拒收无效文件，选段改变后不得回填过期对照", async ({ page }) => {
  const { dialog, script } = await review(page);
  await dialog.getByRole("button", { name: "按选段回填" }).click();
  const upload = dialog.getByRole("button", { name: "选择 SRT 文件" });
  const drag = async (name: string) =>
    upload.evaluate(
      (node, [name, text]) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([text], name));
        for (const event of ["dragover", "drop"])
          node.dispatchEvent(new DragEvent(event, { dataTransfer, bubbles: true, cancelable: true }));
      },
      [name, script],
    );
  await drag("错误.vtt");
  await expect(dialog.getByRole("alert")).toContainText(".srt");
  await drag("外校版本.SRT");
  await expect(dialog.getByText(/外校版本\.SRT/)).toBeVisible();
  const apply = dialog.getByRole("button", { name: "回填所选 1 镜" });
  await expect(apply).toBeEnabled();
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    useWorkbenchStore.setState({ marks: { startUs: 1100000, endUs: 7800000 } });
  });
  await expect(dialog.getByRole("alert")).toContainText("工程已变化");
  await expect(apply).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("窄窗分页核对大量字幕，只呈现一页，跨页勾选不丢失", async ({ page }) => {
  const { dialog, script } = await review(page);
  await dialog.getByRole("button", { name: "按选段回填" }).click();
  await page.setViewportSize({ width: 450, height: 620 });
  const source =
    script.trim() +
    "\n\n" +
    Array.from({ length: 97 }, (_, i) => "未对齐的第 " + i + " 行").join("\n\n");
  await dialog.getByLabel("粘贴 SRT").fill(source);
  await dialog.getByText("预览对齐").click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(40);
  await dialog.getByLabel("回填第1条").check();
  await dialog.getByRole("button", { name: "下一页" }).click();
  await dialog.getByRole("button", { name: "下一页" }).click();
  await expect(dialog.getByRole("checkbox")).toHaveCount(20);
  await expect(dialog.getByRole("button", { name: "回填所选 2 镜" })).toBeEnabled();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.getByRole("button", { name: "需确认 2" }).click();
  await expect(dialog.getByLabel("回填第1条")).toBeChecked();
});

test("异常密集的空段或超长条目在生成预览前明确报错，不截取后继续匹配", async () => {
  const { parseSrt } = await import("../src/lib/srt");
  expect(() => parseSrt("a\n\n".repeat(100001))).toThrow(/10 万/);
  expect(() => parseSrt("1\n00:00:00,000 --> 00:00:01,000\n" + "文".repeat(66000))).toThrow(/第 1 条/);
});
