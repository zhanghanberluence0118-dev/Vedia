import { expect, test, type Page } from "@playwright/test";

test("真实镜头的横竖排列、透明间隔和压缩过的白边仍能按原像素分格", async ({ page }) => {
  await page.goto("/");
  const failures = await page.evaluate(async () => {
    const { detectBoard } = await import("/src/lib/boardDetection.ts");
    const pictures = await Promise.all(
      Array.from({ length: 8 }, async (_, i) =>
        createImageBitmap(
          await (await fetch("/samples/late-tide/media/still" + (i + 1) + ".png")).blob(),
        ),
      ),
    );
    const results: unknown[] = [];
    const c = document.createElement("canvas");
    const ctx = c.getContext("2d")!;
    try {
      for (const [gap, margin, fill, compressed] of [
        [0, 0, "#000", false],
        [1, 0, "#fff", false],
        [5, 9, "#121212", false],
        [8, 12, "transparent", false],
        [4, 8, "#fff", true],
      ] as const) {
        for (const [rows, columns] of [
          [1, 4],
          [3, 1],
          [3, 2],
          [2, 3],
          [3, 3],
          [4, 4],
        ]) {
          c.width = 160 * columns + gap * (columns - 1) + 2 * margin;
          c.height = 90 * rows + gap * (rows - 1) + 2 * margin;
          ctx.fillStyle = fill;
          ctx.fillRect(0, 0, c.width, c.height);
          for (let i = 0; i < rows * columns; i++) {
            const row = Math.floor(i / columns);
            ctx.drawImage(
              pictures[(i + 3 * row) % pictures.length],
              margin + (i % columns) * (160 + gap),
              margin + row * (90 + gap),
              160,
              90,
            );
          }
          const encoded = compressed
            ? await new Promise<Blob>((resolve) =>
                c.toBlob((blob) => resolve(blob!), "image/jpeg", 0.9),
              )
            : c;
          const pixels = await createImageBitmap(encoded);
          const inferred = detectBoard(pixels);
          pixels.close();
          if (
            inferred?.rows !== rows ||
            inferred.columns !== columns ||
            inferred.gap !== gap ||
            inferred.margin !== margin
          )
            results.push({ rows, columns, fill, compressed, gap, margin, inferred });
        }
      }
    } finally {
      pictures.forEach((p) => p.close());
      c.width = c.height = 0;
    }
    return results;
  });
  expect(failures).toEqual([]);
});

test("单张原图、波形、非对称图文页和不可读取的画布都保留手动分格", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { detectBoard } = await import("/src/lib/boardDetection.ts");
    const proposals = [];
    for (const path of [
      "last-train/media/tick.png",
      "last-train/media/1.jpg",
      ...Array.from({ length: 8 }, (_, i) => "late-tide/media/still" + (i + 1) + ".png"),
    ]) {
      const pic = await createImageBitmap(await (await fetch("/samples/" + path)).blob());
      if (detectBoard(pic)) proposals.push(path);
      pic.close();
    }
    const sheet = document.createElement("canvas");
    sheet.width = 350;
    sheet.height = 272;
    const ctx = sheet.getContext("2d")!;
    ctx.fillStyle = "#171719";
    ctx.fillRect(0, 0, 350, 272);
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = ["#ce9075", "#1299d5", "#d56223", "#85c595"][i];
      ctx.fillRect(10 + (i % 2) * 170, 37 + Math.floor(i / 2) * 104, 160, 90);
    }
    const pic = await createImageBitmap(sheet);
    if (detectBoard(pic)) proposals.push("图文页");
    const read = CanvasRenderingContext2D.prototype.getImageData;
    const canvases: HTMLCanvasElement[] = [];
    CanvasRenderingContext2D.prototype.getImageData = function () {
      canvases.push(this.canvas as HTMLCanvasElement);
      throw Error("无法读取像素");
    };
    try {
      if (detectBoard(pic)) proposals.push("画布不可用");
    } finally {
      CanvasRenderingContext2D.prototype.getImageData = read;
      pic.close();
    }
    return { proposals, released: canvases.map((c) => [c.width, c.height]) };
  });
  expect(result).toEqual({ proposals: [], released: [[0, 0]] });
});

const panel = (page: Page) => page.getByRole("dialog", { name: "拆分分镜图" });
const btn = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true });
const field = (page: Page, name: string) => panel(page).getByLabel(name, { exact: true });
async function choose(page: Page, rows: number, columns: number, button = "选择分镜图") {
  const data = await page.evaluate(
    ({ rows, columns }) => {
      const c = document.createElement("canvas");
      c.width = columns * 106 + 10;
      c.height = rows * 62 + 10;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, c.width, c.height);
      for (let i = 0; i < columns * rows; i++) {
        ctx.fillStyle = "rgb(" + (i + 1) * 20 + ",70,110)";
        ctx.fillRect(8 + (i % columns) * 106, 8 + Math.floor(i / columns) * 62, 100, 56);
      }
      return c.toDataURL().split(",")[1];
    },
    { rows, columns },
  );
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), btn(page, button).click()]);
  await picker.setFiles({
    name: "分镜.png",
    mimeType: "image/png",
    buffer: Buffer.from(data, "base64"),
  });
  await expect(panel(page).getByText("识别到 " + rows + " 行 " + columns + " 列")).toBeVisible();
}

test("导入前核对行列，手动设置更换图片时保留，应用与还原也恢复跳过格", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "拆分分镜图", exact: true }).click();
  await choose(page, 2, 3);
  await expect(field(page, "间距")).toHaveValue("6");
  await expect(field(page, "外边距")).toHaveValue("8");
  await expect(btn(page, "加入 6 格")).toBeEnabled();
  await btn(page, "还原分格设置").click();
  await expect(btn(page, "加入 4 格")).toBeEnabled();
  await field(page, "外边距").fill("5");
  await choose(page, 3, 3, "更换");
  await expect(field(page, "外边距")).toHaveValue("5");
  await btn(page, "第 3 格").click();
  await btn(page, "应用识别的网格").click();
  await expect(btn(page, "加入 9 格")).toBeEnabled();
  await btn(page, "还原分格设置").click();
  await expect(btn(page, "第 3 格")).toHaveAttribute("aria-pressed", "false");
  await expect(btn(page, "加入 3 格")).toBeEnabled();
  await btn(page, "应用识别的网格").click();
  await btn(page, "加入 9 格").click();
  await expect(panel(page)).toHaveCount(0);
  const details = () =>
    page.evaluate(async () => {
      const { useWorkbenchStore: s } = await import("/src/store/useWorkbenchStore.ts");
      const { project, undoStack } = s.getState();
      return { history: undoStack.length, sizes: project.assets.map((a) => [a.width, a.height]) };
    });
  expect(await details()).toEqual({ history: 1, sizes: Array(9).fill([100, 56]) });
  await page.keyboard.press("Control+z");
  await expect.poll(details).toEqual({ history: 0, sizes: [] });
});
