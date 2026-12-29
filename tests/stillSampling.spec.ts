import { expect, test } from "@playwright/test";
import { marker, offset, reference } from "./stillFixtures";

test("CFR、稀疏镜头和错开起点的相机素材按成片时钟逐格核验", async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.goto("/");
  const plain = info.outputPath("plain.mp4");
  marker(plain);
  const sparse = info.outputPath("sparse.mp4");
  for (const type of ["sparse", "fast", "slow", "audio", "video", "lateSparse"] as const) {
    const path = info.outputPath(type + ".mp4");
    const delayed = type === "audio" || type === "video" || type === "lateSparse";
    const bytes =
      type === "lateSparse"
        ? offset(sparse, path, "video")
        : type === "audio" || type === "video"
          ? offset(plain, path, type)
          : marker(
              path,
              type === "fast" ? "60000/1001" : type === "slow" ? "2" : "25",
              type === "sparse",
            );
    const expected = reference(path, delayed ? 2.333 : 2);
    const samples = [0, 1, 9, 12, 25, 39, 47, 49, ...(delayed ? [56, 57] : [])];
    const result = await page.evaluate(
      async ({ bytes, samples, type }) => {
        const { renderStill } = await import("/src/lib/stillBrowser.ts");
        const { pictureTiming } = await import("/src/lib/browserRenderTiming.ts");
        const data = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
        const file = new File([data], type + ".mp4", { type: "video/mp4" });
        const adapted = (await pictureTiming(file)).source;
        const asset = {
          kind: "video",
          file_name: file.name,
          source_path: "blob:fixture",
          width: 160,
          height: 90,
        };
        const canvas = document.createElement("canvas");
        canvas.width = 160;
        canvas.height = 90;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        const codes: number[] = [];
        for (const index of samples) {
          const frame = { width: 160, height: 90, sample: (index + 0.5) / 25 - 1e-6, asset };
          const png = await renderStill(frame, () => file);
          const image = new Image();
          image.src = URL.createObjectURL(png);
          await image.decode();
          ctx.drawImage(image, 0, 0);
          URL.revokeObjectURL(image.src);
          let code = 0;
          for (let i = 0; i < 8; i++)
            if (ctx.getImageData(i * 16 + 8, 40, 1, 1).data[0] > 128) code |= 1 << i;
          codes.push(code);
        }
        const original = new Uint8Array(await file.arrayBuffer());
        const short = file.slice(0, 8, file.type);
        return {
          codes,
          unchanged: original.every((v, i) => v === data[i]),
          sameLength: adapted.size === file.size,
          isolated: adapted !== file,
          fallback: (await pictureTiming(short)).source === short,
          decoders: document.querySelectorAll("[data-frame-decoder]").length,
        };
      },
      { bytes, samples, type },
    );
    expect(result, type).toEqual({
      codes: samples.map((i) => expected[i]),
      unchanged: true,
      sameLength: true,
      isolated: delayed,
      fallback: true,
      decoders: 0,
    });
  }
});

test("只解析工程登记的原片。损坏、超长、超限、缺取帧能力和取消均清理资源", async ({ page }, info) => {
  const bytes = marker(info.outputPath("clock.mp4"));
  await page.goto("/");
  const result = await page.evaluate(async (bytes) => {
    const { renderStill } = await import("/src/lib/stillBrowser.ts");
    const raw = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
    const file = new File([raw], "clock.mp4", { type: "video/mp4" });
    const asset = {
      kind: "video",
      file_name: file.name,
      source_path: "offline://source",
      width: 160,
      height: 90,
    };
    const frame = { width: 160, height: 90, sample: 0.5, asset };
    const message = async (task: Promise<Blob>) =>
      task.then(
        () => "success",
        (err) => String(err.message),
      );
    const controller = new AbortController();
    const cancelled = message(renderStill(frame, () => new Promise(() => {}), controller.signal));
    controller.abort();
    const missing = await message(renderStill(frame, () => undefined));
    const broken = await message(
      renderStill(frame, () => new Blob(["not a movie"], { type: "video/mp4" })),
    );
    const short = await message(renderStill({ ...frame, sample: 3 }, () => file));
    const huge = await message(
      renderStill({ ...frame, asset: { ...asset, width: 5000, height: 5000 } }, () => file),
    );
    const old = window.VideoFrame;
    (window as any).VideoFrame = undefined;
    const unsupported = await message(renderStill(frame, () => file));
    window.VideoFrame = old;
    return {
      cancelled: await cancelled,
      missing,
      broken,
      short,
      huge,
      unsupported,
      decoders: document.querySelectorAll("[data-frame-decoder]").length,
    };
  }, bytes);
  expect(result.cancelled).toContain("已取消");
  expect(result.missing).toContain("缺少素材");
  expect(result.broken).toContain("内容与素材类型不符");
  expect(result.short).toContain("短于所选位置");
  expect(result.huge).toContain("4096");
  expect(result.unsupported).toContain("VideoFrame");
  expect(result.decoders).toBe(0);
});

test("29.97 工程独立取整切点与入点，片尾和尺寸校验与桌面一致", async ({ page }) => {
  await page.goto("/?example");
  await expect(page.getByLabel("工程名称")).toHaveValue("末班车");
  const result = await page.evaluate(async () => {
    const { useWorkbenchStore } = await import("/src/store/useWorkbenchStore.ts");
    const { planStill } = await import("/src/lib/still.ts");
    const p = structuredClone(useWorkbenchStore.getState().project);
    p.settings.fps = "29.97";
    const ep = p.episodes[0];
    ep.bgm_clips = [];
    ep.cuts = [];
    ep.scenes = ep.scenes.slice(0, 1);
    ep.scenes[0].shots = ep.scenes[0].shots.slice(0, 2);
    const [blank, shot] = ep.scenes[0].shots;
    blank.active_picture_id = null;
    blank.fallback_duration_us = 517000;
    shot.picture_takes[0].trim_out_us = 1120000;
    const frame = planStill(p, 530000);
    const tail = planStill(p, 1157000);
    const error = (source: any, at: number) => {
      try {
        planStill(source, at);
        return "";
      } catch (err) {
        return String((err as Error).message);
      }
    };
    const size = (width: number, height: number) =>
      error({ ...p, settings: { ...p.settings, width, height } }, 530000);
    return {
      index: frame.index,
      sample: frame.sample,
      tail: tail.index,
      empty: error(p, 516999),
      beyond: error(p, 1157001),
      edge: size(8193, 16),
      area: size(4096, 4097),
    };
  });
  // 13 ms into the second shot. Rounding that difference first would
  // return frame 14 of the source instead of the movie's frame 15.
  expect(result.index).toBe(16);
  expect(result.sample).toBeCloseTo((15.5 * 1001) / 30000 - 1e-6, 8);
  expect(result.tail).toBe(34);
  expect(result.empty).toContain("没有可导出");
  expect(result.beyond).toContain("时间范围无效");
  expect(result.edge).toContain("8192");
  expect(result.area).toContain("4096");
});
