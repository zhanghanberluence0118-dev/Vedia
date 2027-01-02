import { assembleEpisode } from "../store/useWorkbenchStore";
import { resolveCaptionStyle, drawCaptions } from "./captionStyle";
import { cutTransitions, transitionAt } from "./transitions";
import type { RenderTimeline } from "./browserRenderPlan";

export function packageFrame(
  ctx: CanvasRenderingContext2D,
  timeline: RenderTimeline,
  frameIndex: number,
  hold: CanvasRenderingContext2D | null,
) {
  const { width, height, fps } = timeline.plan;
  const timeUs = timeline.startUs + Math.round((frameIndex * 1e6) / fps);
  const shots = timeline.project?.episodes.length ? assembleEpisode(timeline.project) : [];
  const blend = shots.length ? transitionAt(cutTransitions(shots), timeUs) : null;
  if (blend && hold) {
    const image = ctx.getImageData(0, 0, width, height);
    ctx.save();
    if (blend.black > 0) {
      ctx.fillStyle = "#000";
      ctx.globalAlpha = blend.black;
      ctx.fillRect(0, 0, width, height);
    } else if (blend.outgoing > 0 && blend.incoming > 0) {
      ctx.globalAlpha = 1;
      ctx.putImageData(image, 0, 0);
      ctx.globalAlpha = blend.cut.cutUs > timeUs ? blend.incoming : blend.outgoing;
      ctx.drawImage(hold.canvas, 0, 0);
    }
    ctx.restore();
  }
  if (timeline.project?.settings.burn_subtitles) {
    const shot = shots.find(
      (item) => timeUs >= item.timeline_start_us && timeUs < item.timeline_start_us + item.duration_us,
    );
    if (shot?.subtitle_enabled && shot.dialogue_text.trim()) {
      drawCaptions(
        ctx,
        shot.dialogue_text,
        width,
        height,
        resolveCaptionStyle(timeline.project?.settings.subtitle_style),
      );
    }
  }
}

export function captureHold(ctx: CanvasRenderingContext2D) {
  const canvas = document.createElement("canvas");
  canvas.width = ctx.canvas.width;
  canvas.height = ctx.canvas.height;
  const hold = canvas.getContext("2d");
  if (!hold) return null;
  hold.drawImage(ctx.canvas, 0, 0);
  return hold;
}
