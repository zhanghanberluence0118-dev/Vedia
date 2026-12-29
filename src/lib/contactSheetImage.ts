import { invoke } from "@tauri-apps/api/core";
import { isTauriEnv, errorMessage } from "./api";
import { downloadBlob } from "./browserFiles";
import { SheetFault, type SheetPlan } from "./contactSheet";
import { projectBlob } from "./projectMedia";
import { formatTimecode, uid, frameUs } from "./time";

export interface SheetImage {
  blob: Blob;
  boxes?: { x: number; y: number; width: number; height: number }[];
  width: number;
  height: number;
}
const byteLimit = 72 * 1024 * 1024;

function check(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("已取消", "AbortError");
}

async function surface(
  w: number,
  h: number,
  signal: AbortSignal,
  paint: (ctx: CanvasRenderingContext2D) => Promise<void>,
): Promise<SheetImage> {
  check(signal);
  if (!(w > 0 && h > 0 && w <= 4096 && h <= 4096)) throw Error("分镜图尺寸无效，请调整列数。");
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  try {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw Error("无法创建分镜画布，请关闭其他预览后重试。");
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    await paint(ctx);
    check(signal);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    check(signal);
    if (!blob?.size || blob.type !== "image/png" || blob.size > byteLimit)
      throw Error("无法编码分镜图，请调整列数后重试。");
    return { blob, width: w, height: h };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function decode(
  sheet: SheetImage,
  signal: AbortSignal,
  paint: (image: HTMLImageElement) => void,
) {
  check(signal);
  const image = new Image();
  const url = URL.createObjectURL(sheet.blob);
  const cancel = () => image.removeAttribute("src");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    image.src = url;
    await image.decode();
    check(signal);
    if (image.naturalWidth !== sheet.width || image.naturalHeight !== sheet.height)
      throw Error("图片尺寸与分镜布局不一致。");
    paint(image);
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    URL.revokeObjectURL(url);
  }
}

// A replacement request must wait until native cancellation has released
// the previous job. Never send a queued job after its dialog has gone away.
let released = Promise.resolve();
// A one-cell render at project size shares the native source checks, memory
// budget, cancellation and PNG validation. It never opens a save dialog.
export function nativeStillPng(project: SheetPlan["project"], playheadUs: number, signal: AbortSignal) {
  const { width, height } = project.settings;
  return nativeGrid(
    {
      project,
      positionsUs: [playheadUs],
      grid: { width, height, cellWidth: width, cellHeight: height, rows: 1, columns: 1 },
    },
    signal,
  ).then((result) => result.blob);
}

function nativeGrid(plan: Pick<SheetPlan, "project" | "grid" | "positionsUs">, signal: AbortSignal) {
  const run = released.then(async () => {
    check(signal);
    const jobId = uid();
    const cancel = () => void invoke("cancel_storyboard", { jobId }).catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const { width, height, columns, cellWidth, cellHeight } = plan.grid;
      const bytes = await invoke<ArrayBuffer>("render_storyboard", {
        jobId,
        project: plan.project,
        positionsUs: plan.positionsUs,
        columns,
        cellWidth,
        cellHeight,
      });
      check(signal);
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 24 || bytes.byteLength > byteLimit)
        throw Error("未收到完整的分镜图。");
      const png = new DataView(bytes);
      if (
        png.getUint32(0) !== 0x89504e47 ||
        png.getUint32(4) !== 0x0d0a1a0a ||
        png.getUint32(16) !== width ||
        png.getUint32(20) !== height
      )
        throw Error("收到的分镜图尺寸不正确。");
      return { blob: new Blob([bytes], { type: "image/png" }), width, height };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  });
  released = run.then(
    () => {},
    () => {},
  );
  return run;
}

export async function renderGrid(
  plan: SheetPlan,
  signal: AbortSignal,
  progress: (count: number) => void,
) {
  if (isTauriEnv()) {
    try {
      return await nativeGrid(plan, signal);
    } catch (error) {
      check(signal);
      const match = /^第 (\d+) 格 · (?:第 \d+ 场第 \d+ 镜 · )?(.+)$/u.exec(errorMessage(error));
      // The desktop renderer numbers tiles within this page. Navigation
      // needs their actual positions in the episode, even for a selection.
      const cell = match && plan.cells[Number(match[1]) - 1];
      if (match && cell) throw new SheetFault("取帧失败。" + match[2], cell);
      throw error;
    }
  }
  const { withStillCanvas } = await import("./stillBrowser");
  const { width, height, columns, cellWidth, cellHeight } = plan.grid;
  // Only keep one source decoder, one tile, and the destination alive. In
  // particular a sixteen-shot page cannot launch sixteen media elements.
  return surface(width, height, signal, async (ctx) => {
    for (let i = 0; i < plan.frames.length; i++) {
      check(signal);
      try {
        await withStillCanvas(plan.frames[i], projectBlob, signal, (img) => {
          ctx.drawImage(img, (i % columns) * cellWidth, Math.floor(i / columns) * cellHeight);
        });
        progress(i + 1);
      } catch (error) {
        check(signal);
        throw new SheetFault("取帧失败。" + errorMessage(error), plan.cells[i]);
      }
    }
  });
}

// Defaults travel as a length-prefixed name, never a save path. The native
// picker validates and re-encodes the picture before publishing a new file.
export async function saveSheet(image: SheetImage, name: string, signal: AbortSignal) {
  check(signal);
  if (!isTauriEnv()) {
    downloadBlob(image.blob, name);
    return name;
  }
  const filename = new TextEncoder().encode(name);
  if (filename.length > 512 || image.blob.size > byteLimit) throw Error("分镜图文件或名称过长。");
  const packet = new Uint8Array(2 + filename.length + image.blob.size);
  new DataView(packet.buffer).setUint16(0, filename.length);
  packet.set(filename, 2);
  packet.set(new Uint8Array(await image.blob.arrayBuffer()), 2 + filename.length);
  check(signal);
  return invoke<string | null>("save_storyboard", packet);
}

const paper = "#0e0e10";
const white = "#f5f5f6";
const grey = "#b7b7bf";
const pad = (value: number) => String(value).padStart(2, "0");

// Keep image pixels independent of labels. Switching to a plain grid is
// lossless and never samples the input videos a second time.
export async function addCaptions(plan: SheetPlan, raw: SheetImage, signal: AbortSignal) {
  const { columns, rows, cellWidth, cellHeight } = plan.grid;
  const w = 640,
    h = (w * cellHeight) / cellWidth,
    margin = 38,
    gap = 22;
  const caption = 92,
    head = 96;
  const width = 2 * margin + columns * w + (columns - 1) * gap;
  const height = head + (h + caption) * rows + 12;
  const scale = Math.min(4096 / width, 4096 / height, Math.max(1, cellWidth / w));
  const family = getComputedStyle(document.body).fontFamily;
  const segmenter =
    typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter("zh", { granularity: "grapheme" })
      : undefined;
  const ep = plan.project.episodes.find((e) => e.id === plan.project.active_episode_id);
  const episode = ep?.title.trim() || "第 " + (ep?.number ?? 1) + " 集";
  const rate = Number((1e6 / frameUs(plan.project.settings.fps)).toFixed(3)) + " fps";
  const count = plan.cells.length + " 镜";
  const page = plan.pages > 1 ? "     " + (plan.page + 1) + " / " + plan.pages : "";
  const px = (v: number) => Math.round(v * scale);
  await document.fonts.ready;
  const boxes: NonNullable<SheetImage["boxes"]> = [];
  const plate = await surface(px(width), px(height), signal, async (ctx) => {
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.textBaseline = "middle";
    function label(
      text: string,
      x: number,
      y: number,
      size: number,
      weight: number,
      color: string,
      limit: number,
      align: "left" | "right" = "left",
    ) {
      ctx.fillStyle = color;
      ctx.font = weight + " " + size * scale + "px " + family;
      ctx.textAlign = align;
      // A very long title or an unbroken line must not spill into the
      // adjacent still. Measure in the same font and at the final resolution.
      const value = text.trim().replace(/\s+/gu, " ");
      let result = value;
      if (ctx.measureText(value).width > px(limit)) {
        // Keep combining accents, ZWJ emoji and flags intact at the edge.
        const glyphs: string[] = [];
        for (const part of segmenter?.segment(value) ?? value) {
          glyphs.push(typeof part === "string" ? part : part.segment);
          if (glyphs.length >= 512) break;
        }
        let lo = 0,
          hi = glyphs.length;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (ctx.measureText(glyphs.slice(0, mid).join("") + "…").width > px(limit)) hi = mid - 1;
          else lo = mid;
        }
        result = glyphs.slice(0, lo).join("") + "…";
      }
      ctx.fillText(result, px(x), px(y));
      return ctx.measureText(result).width / scale;
    }
    const right = width - margin;
    const info = label(
      episode + "    ·    " + count + "    ·    " + rate + page,
      right,
      51,
      17,
      480,
      grey,
      width * 0.43,
      "right",
    );
    label(
      plan.project.name.trim() || "未命名工程",
      margin,
      51,
      33,
      600,
      white,
      width - 2 * margin - info - 28,
    );
    await decode(raw, signal, (image) => {
      for (const [i, cell] of plan.cells.entries()) {
        const col = i % columns,
          row = Math.floor(i / columns);
        const x = margin + col * (w + gap),
          y = head + row * (h + caption);
        ctx.drawImage(
          image,
          col * cellWidth,
          row * cellHeight,
          cellWidth,
          cellHeight,
          px(x),
          px(y),
          px(x + w) - px(x),
          px(y + h) - px(y),
        );
        boxes.push({
          x: px(x),
          y: px(y),
          width: px(x + w) - px(x),
          height: px(y + h + caption) - px(y),
        });
        const shot = cell.shot;
        const address = pad(shot.scene_number) + " / " + pad(shot.shot_number);
        const addressWidth = label(address, x, y + h + 28, 16, 520, grey, 135);
        const clockWidth = label(
          formatTimecode(plan.frames[i].timeUs),
          x + w,
          y + h + 28,
          16,
          490,
          grey,
          160,
          "right",
        );
        label(
          shot.title.trim() || "未命名镜头",
          x + addressWidth + 16,
          y + h + 28,
          20,
          570,
          white,
          w - addressWidth - clockWidth - 32,
        );
        label(shot.dialogue_text, x, y + h + 58, 17, 420, grey, w);
      }
    });
  });
  return { ...plate, boxes };
}
