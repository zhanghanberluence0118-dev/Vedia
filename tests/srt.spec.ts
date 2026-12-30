import { openThreeShots } from "./episode";
import { expect, test } from "@playwright/test";
import { cue } from "../src/lib/subtitles";
import { alignSrt, decodeSrt } from "../src/lib/srt";
import type { AssembledShot } from "../src/types/vedia";

function row(index: number, text: string, enabled = true) {
  return cue(
    {
      shot_id: String(index),
      dialogue_text: text,
      subtitle_enabled: enabled,
      timeline_start_us: 3e6 * index + 999,
      duration_us: 3e6,
    } as AssembledShot,
    index,
  );
}

const first = "1\n00:00:00,000 --> 00:00:03,000\n校对甲";
const second = "2\n00:00:03,000 --> 00:00:06,000\n校对乙";
const third = "3\n00:00:06,000 --> 00:00:09,000\n校对丙";

test("按微秒向下取整的起止时间匹配乱序、BOM、多行和跳号 SRT", () => {
  const rows = [row(0, "甲"), row(1, "乙", false), row(2, " 丙 \n\n 丁 ")];
  const source =
    "\uFEFF" + third.replace("校对丙", "丙\n丁") + "\n\n" + first.replace("1\n", "") + "\n继续";
  const text = decodeSrt(new TextEncoder().encode(source.replaceAll("\n", "\r\n")));
  const entries = alignSrt(text, rows, "25/1");
  expect(entries[0].reason).toBe("台词未变化");
  expect(entries[1].change).toEqual({ id: "0", before: "甲", after: "校对甲\n继续" });
  expect(entries[1].state).toBe("准确");
  expect(decodeSrt(new Uint8Array([0xff, 0xfe, 0x32, 0x75]))).toBe("甲");
  expect(decodeSrt(new Uint8Array([0xfe, 0xff, 0x75, 0x32]))).toBe("甲");
  expect(() => decodeSrt(new Uint8Array([0xfe, 0xfd]))).toThrow();
});

test("重复、空白、歧义、非法与跨镜条目禁止覆盖", () => {
  const rows = [row(0, "甲"), row(1, "乙"), row(2, "丙")];
  const invalid = [
    first,
    first.replace("校对甲", "另一条"),
    second.replace("校对乙", ""),
    third.replace("09,000", "60,000"),
    first.replace("03,000", "06,000"),
  ];
  const items = alignSrt(invalid.join("\n\n"), rows, "25/1");
  expect(items.every((i) => !i.change)).toBe(true);
  expect(items.map((i) => i.reason)).toEqual([
    "多条字幕对应同一镜头",
    "多条字幕对应同一镜头",
    "校对稿为空",
    "时间码或分段格式错误",
    "时间与单镜不符",
  ]);
  expect(alignSrt(first, [rows[0], { ...rows[0], id: "another" }], "25/1")[0].reason).toBe(
    "匹配到多个镜头",
  );
  expect(alignSrt(first + "\n" + second, rows, "25/1")[0].change).toBeUndefined();
});

test("关闭、原文为空、格式标记与一帧内偏移都需手动勾选", () => {
  const rows = [row(0, "甲", false), row(1, ""), row(2, "丙")];
  const result = alignSrt(
    [first, second, third.replace("校对丙", "<i>丙</i>")].join("\n\n"),
    rows,
    "25/1",
  );
  expect(result.map((i) => i.reason)).toEqual(["字幕已关闭", "原台词为空", "含格式标记"]);
  expect(result.every((i) => i.state === "需确认" && i.change)).toBe(true);
  expect(alignSrt(third.replace("09,000", "09,040"), rows, "25/1")[0].state).toBe("需确认");
  expect(alignSrt(third.replace("09,000", "09,041"), rows, "25/1")[0].state).toBe("跳过");
});

test("粘贴校对稿后逐句选择，保留手工字幕开关，同批回填一次撤销", async ({ page }) => {
  await openThreeShots(page);
  await page.getByRole("button", { name: "字幕校对", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "字幕校对" });
  const lines = [1, 2, 3].map((i) => panel.getByLabel(`第${i}镜台词`));
  const old = await Promise.all(lines.map((l) => l.inputValue()));
  await panel.getByLabel("第2镜字幕开关").uncheck();
  await panel.getByText("回填 SRT").click();
  const dialog = page.getByRole("dialog", { name: "回填 SRT" });
  await dialog.getByLabel("粘贴 SRT").fill([first, second, third].join("\n\n"));
  await dialog.getByText("预览对齐").click();
  await expect(dialog.getByLabel("回填第1条")).toBeChecked();
  await expect(dialog.getByLabel("回填第2条")).not.toBeChecked();
  await dialog.getByLabel("回填第1条").uncheck();
  await dialog.getByRole("button", { name: "需确认 1" }).click();
  await dialog.getByLabel("回填第2条").check();
  await dialog.getByText("回填所选 2 镜").click();
  await expect(dialog).toHaveCount(0);
  await expect(lines[0]).toHaveValue(old[0]);
  await expect(lines[1]).toHaveValue("校对乙");
  await expect(lines[2]).toHaveValue("校对丙");
  await expect(panel.getByLabel("第2镜字幕开关")).not.toBeChecked();
  await page.keyboard.press("Control+z");
  for (const [index, line] of lines.entries()) await expect(line).toHaveValue(old[index]);
  await expect(panel.getByLabel("第2镜字幕开关")).not.toBeChecked();
});

test("本地文件预览禁止重复行，工程变化后阻止过期回填", async ({ page }) => {
  await openThreeShots(page);
  await page.getByRole("button", { name: "字幕校对", exact: true }).click();
  await page.getByRole("button", { name: "回填 SRT" }).click();
  const dialog = page.getByRole("dialog", { name: "回填 SRT" });
  await dialog.getByLabel("SRT 文件", { exact: true }).setInputFiles({
    name: "外校.srt",
    mimeType: "text/plain",
    buffer: Buffer.from("\uFEFF" + [first, first, third].join("\n\n")),
  });
  await expect(dialog.getByLabel("回填第1条")).toBeDisabled();
  await expect(dialog.getByLabel("回填第2条")).toBeDisabled();
  await expect(dialog.getByText("回填所选 1 镜")).toBeEnabled();
  await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const s = useWorkbenchStore.getState();
    s.updateShotText(s.selectedShotId, { dialogue_text: "新台词" });
  });
  await expect(dialog.getByText("回填所选 1 镜")).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("工程已变化");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("第1镜台词")).toHaveValue("新台词");
});

test("按导出的选段时钟回填，先截取再取整，跨边界的镜头即使准确也需逐条确认", async () => {
  const { subtitles } = await import("../src/lib/browserDocuments");
  const shots = Array.from(
    { length: 5 },
    (_, index) =>
      ({
        shot_id: "shot" + index,
        timeline_start_us: 999 + index * 3000000,
        duration_us: 3000000,
        dialogue_text: "原文" + index,
        subtitle_enabled: true,
        shot_number: index + 1,
        scene_number: 1,
        title: "窗外",
      }) as AssembledShot,
  );
  const rows = shots.map(cue);
  const range = { startUs: 3500154, endUs: 11250310 };
  const text = (await subtitles(shots, range).text()).replaceAll("原文", "已校对");
  expect(text).toContain("00:00:02,500 --> 00:00:05,500");
  const aligned = alignSrt(text, rows, "25", range);
  expect(aligned.map((i) => i.state)).toEqual(["需确认", "准确", "需确认"]);
  expect(aligned.map((i) => i.change?.id)).toEqual(["shot1", "shot2", "shot3"]);
  expect(aligned[0].reason).toContain("整镜台词");
  expect(aligned[2].row).toBe(rows[3]);
  expect(aligned[1].change).toEqual({ id: "shot2", before: "原文2", after: "已校对2" });
  expect(alignSrt(text, rows, "25").every((i) => i.state === "跳过")).toBe(true);
  const duplicate = alignSrt(text + "\n" + text, rows, "25", range);
  expect(duplicate.every((i) => !i.change)).toBe(true);
  const slice = { startUs: 3000999, endUs: 9000999 };
  expect(
    alignSrt(first + "\n\n" + second, rows, "25", slice).map((i) => [i.change?.id, i.state]),
  ).toEqual([
    ["shot1", "准确"],
    ["shot2", "准确"],
  ]);
  expect(() => alignSrt(text, rows, "25", { startUs: 5, endUs: 5 })).toThrow(/选段已失效/);
  expect(() => alignSrt(text, rows, "25", { startUs: 0, endUs: rows[4].end + 1 })).toThrow(
    /选段已失效/,
  );
});
