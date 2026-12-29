import { expect, test } from "@playwright/test";
test("实际像素拆格排除分隔线，跳格保留源编号，末格回调取消也不会返回半批", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { boardCells, readBoard, splitBoard } = await import("/src/lib/boardFrames.ts");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const grid = { rows: 2, columns: 3, margin: 3, gap: 4 };
    const cells = boardCells((canvas.width = 114), (canvas.height = 67), grid);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 114, 67);
    for (const [i, c] of cells.entries()) {
      ctx.fillStyle = "rgb(" + (i + 1) * 30 + ",50,10)";
      ctx.fillRect(c.x, c.y, c.width, c.height);
    }
    const file = new File([await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!)))], "board.png", {
      type: "image/png",
    });
    const board = await readBoard(file);
    try {
      const source = [5, 2, 0, 3];
      const progress: number[][] = [];
      const batch = await splitBoard(board, grid, {
        name: "夏日",
        selected: source,
        progress: (i, n) => progress.push([i, n]),
      });
      const readings = [];
      for (const f of batch) {
        const bitmap = await createImageBitmap(f);
        ctx.clearRect(0, 0, 114, 67);
        ctx.drawImage(bitmap, 0, 0);
        const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
        const red = Array.from(new Set(pixels.filter((_, i) => i % 4 === 0)));
        readings.push([f.name, bitmap.width, bitmap.height, red]);
        bitmap.close();
      }
      const errors = [];
      for (const selected of [[], [-1], [8], [1, 1], [3.5], [2, 4]]) {
        const c = new AbortController();
        try {
          await splitBoard(board, grid, {
            selected,
            signal: c.signal,
            progress: (done, total) => {
              if (done === total) c.abort();
            },
          });
        } catch (e) {
          errors.push(e.name);
        }
      }
      return { readings, progress, errors };
    } finally {
      board.close();
    }
  });
  expect(result.readings).toEqual([
    ["夏日-06.png", 33, 28, [180]],
    ["夏日-03.png", 33, 28, [90]],
    ["夏日-01.png", 33, 28, [30]],
    ["夏日-04.png", 33, 28, [120]],
  ]);
  expect(result.progress).toEqual([
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
  ]);
  expect(result.errors).toEqual(["Error", "Error", "Error", "Error", "Error", "AbortError"]);
});

test("尺寸上限在解码前生效，伪装链接与取消请求不会打开解码器", async ({ page }) => {
  await page.goto("/");
  const out = await page.evaluate(async () => {
    const { readBoard } = await import("/src/lib/boardFrames.ts");
    const original = window.createImageBitmap;
    let calls = 0;
    window.createImageBitmap = (...args) => {
      calls++;
      throw new Error("decoder");
    };
    const errors: string[] = [];
    try {
      const png = new Uint8Array(36);
      png.set([137, 80, 78, 71, 13, 10, 26, 10]);
      const header = new DataView(png.buffer);
      header.setUint32(16, 12000);
      header.setUint32(20, 9000);
      for (const bytes of [
        png,
        new TextEncoder().encode('<svg><image href="https://invalid.invalid"></image></svg>'),
        png,
      ]) {
        const c = new AbortController();
        if (errors.length === 2) c.abort();
        try {
          await readBoard(new File([bytes], "board.png"), c.signal);
        } catch (e) {
          errors.push(e.message);
        }
      }
    } finally {
      window.createImageBitmap = original;
    }
    return { calls, errors };
  });
  expect(out.calls).toBe(0);
  expect(out.errors[0]).toContain("分辨率过高");
  expect(out.errors[1]).toContain("内容与所选类型不符");
  expect(out.errors[2]).toBe("已取消");
});

test("桌面提交原始二进制流和两项长度，拒绝数量、分辨率、路径不符的回执", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { persistFrames } = await import("/src/lib/boardImport.ts");
    const files = [
      new File([new Uint8Array([2, 4])], "a.png"),
      new File([new Uint8Array([8, 1, 0])], "b.png"),
    ];
    const first = { kind: "image", source_path: "/a", width: 300, height: 150 };
    const second = { ...first, source_path: "/b" };
    const invocations = [];
    const errors = [];
    let began = 0;
    try {
      for (const assets of [
        [first],
        [first, first],
        [first, { ...second, width: 15 }],
        [first, second],
      ]) {
        window.__TAURI_INTERNALS__ = {
          invoke: async (action, args, opts) => {
            invocations.push([action, Array.from(args), opts.headers]);
            return assets;
          },
        };
        try {
          await persistFrames(files, 300, 150, () => began++);
        } catch (e) {
          errors.push(e.message);
        }
      }
      try {
        await persistFrames([{ size: 200 * 1024 * 1024 + 1 }], 300, 150, () => began++);
      } catch (e) {
        errors.push(e.message);
      }
    } finally {
      delete window.__TAURI_INTERNALS__;
    }
    return { invocations, began, errors };
  });
  expect(result.began).toBe(4);
  expect(result.errors).toHaveLength(4);
  expect(result.invocations).toHaveLength(4);
  expect(result.invocations[0]).toEqual([
    "persist_board_frames",
    [2, 4, 8, 1, 0],
    { "X-Vedia-Frames": "2", "X-Vedia-Bytes": "5" },
  ]);
});
