import type { SubtitleStyle } from "../types/vedia";

export interface CaptionPreset {
  id: SubtitleStyle;
  label: string;
  hint: string;
}

export const CAPTION_PRESETS: CaptionPreset[] = [
  { id: "default", label: "默认描边", hint: "沿用当前监视器字幕" },
  { id: "vertical_stroke", label: "竖屏大字描边", hint: "短剧竖屏常用大字" },
  { id: "cinema_bottom", label: "电影底部细字", hint: "横屏底部细字" },
  { id: "high_contrast", label: "高对比白底黑字", hint: "强对比底板" },
];

export function resolveCaptionStyle(value: unknown): SubtitleStyle {
  return CAPTION_PRESETS.some((preset) => preset.id === value)
    ? (value as SubtitleStyle)
    : "default";
}

export interface CaptionPaint {
  fill: string;
  stroke: string;
  strokeWidth: number;
  background: string | null;
  fontScale: number;
  weight: number;
  bottom: number;
}

export function captionPaint(style: SubtitleStyle, portrait: boolean): CaptionPaint {
  switch (style) {
    case "vertical_stroke":
      return {
        fill: "#ffffff",
        stroke: "#111111",
        strokeWidth: portrait ? 6 : 4,
        background: null,
        fontScale: portrait ? 0.048 : 0.04,
        weight: 700,
        bottom: 0.12,
      };
    case "cinema_bottom":
      return {
        fill: "#f4f1ea",
        stroke: "#000000",
        strokeWidth: 2,
        background: null,
        fontScale: 0.028,
        weight: 500,
        bottom: 0.08,
      };
    case "high_contrast":
      return {
        fill: "#111111",
        stroke: "#111111",
        strokeWidth: 0,
        background: "#f7f7f4",
        fontScale: portrait ? 0.04 : 0.034,
        weight: 650,
        bottom: 0.11,
      };
    default:
      return {
        fill: "#ffffff",
        stroke: "#000000",
        strokeWidth: 3,
        background: null,
        fontScale: 0.035,
        weight: 500,
        bottom: 0.07,
      };
  }
}

export function drawCaptions(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  style: SubtitleStyle,
) {
  const lines = text
    .split(/\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3);
  if (!lines.length) return;
  const paint = captionPaint(style, height > width);
  const size = Math.max(14, Math.round(Math.min(width, height) * paint.fontScale * (height > width ? 1.15 : 1)));
  ctx.save();
  ctx.font = `${paint.weight} ${size}px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lineHeight = Math.round(size * 1.33);
  const block = lineHeight * lines.length;
  const maxWidth = width * 0.86;
  let y = height * (1 - paint.bottom) - block / 2;
  for (const line of lines) {
    const metrics = ctx.measureText(line);
    const w = Math.min(maxWidth, metrics.width);
    if (paint.background) {
      const padX = size * 0.45;
      const padY = size * 0.22;
      ctx.fillStyle = paint.background;
      ctx.fillRect(width / 2 - w / 2 - padX, y - lineHeight / 2 + padY / 2, w + padX * 2, lineHeight - padY);
    }
    if (paint.strokeWidth) {
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = paint.strokeWidth;
      ctx.strokeStyle = paint.stroke;
      ctx.strokeText(line, width / 2, y, maxWidth);
    }
    ctx.fillStyle = paint.fill;
    ctx.fillText(line, width / 2, y, maxWidth);
    y += lineHeight;
  }
  ctx.restore();
}
