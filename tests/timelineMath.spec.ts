import { test, expect } from "@playwright/test";
import { frameUs, nearestFrame } from "../src/lib/time";
import { dropPosition, rulerPoint, timelineTicks, trackWindow, trimEdge } from "../src/lib/timeline";
import type { AssembledShot } from "../src/types/vedia";

const shots = Array.from(
  { length: 1000 },
  (_, i) =>
    ({
      shot_id: "s" + i,
      timeline_start_us: i * 3000000,
      duration_us: 3000000,
      picture_take: { trim_in_us: 400000, trim_out_us: 3400000 },
      picture_asset: { duration_us: 3600000 },
    }) as AssembledShot,
);

test("标尺磁吸按屏幕距离判断，临时绕开后仍落在整集帧网格", () => {
  const point = (time: number, snap = true, zoom = 100) =>
    rulerPoint(shots, time, 3000e6, 40000, zoom, snap, [1e6]);
  expect(point(2.95e6)).toEqual({ time: 3e6, snap: "切点" });
  expect(point(2.95e6, false)).toEqual({ time: 2960000, snap: "" });
  expect(point(2.95e6, true, 200)).toEqual({ time: 2960000, snap: "" });
  expect(point(1.05e6)).toEqual({ time: 1e6, snap: "标记" });
  expect(point(3600e6).time).toBe(3000e6);
});

test("分数帧率在长时间轴远端的每格时钟准确，缩放不会堆叠标签", () => {
  const fps = "30000/1001";
  const frame = frameUs(fps);
  const zoom = 960;
  const ticks = timelineTicks(7200e6, zoom, 3600 * zoom, 1100, fps);
  expect(ticks.length).toBeGreaterThan(30);
  for (const [i, tick] of ticks.entries()) {
    expect((tick.t * 1e6) / frame).toBeCloseTo(nearestFrame(tick.t * 1e6, frame), 6);
    if (i) expect((tick.t - ticks[i - 1].t) * 1e6).toBeCloseTo(frame, 5);
  }
  expect(ticks.some((tick) => /;\d{2}$/.test(tick.label))).toBe(true);
  for (const scale of [0.01, 0.1, 2, 4, 60, 72, 200, 1200]) {
    const labels = timelineTicks(7200e6, scale, 0, 1920, fps).filter((t) => t.label);
    expect(labels[0]?.t).toBe(0);
    for (let i = 1; i < labels.length; i++)
      expect((labels[i].t - labels[i - 1].t) * scale).toBeGreaterThan(79);
  }
});

test("拖动裁边的越界、半帧舍入和反向修剪保持有效片段", () => {
  const shot = shots[0],
    frame = frameUs("25");
  expect(trimEdge(shot, "trim_in_us", -20, frame)).toMatchObject({ value: 0, limit: "已到片头" });
  expect(trimEdge(shot, "trim_out_us", 20, frame)).toMatchObject({ value: 3600000, limit: "已到片尾" });
  for (const edge of ["trim_in_us", "trim_out_us"] as const) {
    expect(trimEdge(shot, edge, edge === "trim_in_us" ? 500 : -500, frame)?.duration).toBe(100000);
    const tie = {
      ...shot,
      duration_us: 250000,
      picture_take: { ...shot.picture_take!, trim_out_us: 650000 },
    };
    const change = trimEdge(tie, edge, edge === "trim_in_us" ? -1 : 1, frameUs("30"));
    expect(change?.duration).toBe(283334);
  }
});

test("移动时用目标片段中点判断前后，多选集合内不落位", () => {
  const moving = new Set(["s0", "s2"]);
  expect(dropPosition(shots, 4e6, moving)).toMatchObject({ at: 3e6, side: "before" });
  expect(dropPosition(shots, 5e6, moving)).toMatchObject({ at: 6e6, side: "after" });
  expect(dropPosition(shots, 6e6, moving)).toBeNull();
  expect(dropPosition(shots, 5000e6, moving)?.at).toBe(3000e6);
  expect(trackWindow(shots, 0, 1000, 1 / 3).overview).toBe(true);
  const { first, last, overview } = trackWindow(shots, 150000, 1000, 100);
  expect(overview).toBe(false);
  expect(first).toBeLessThan(500);
  expect(last).toBeLessThan(510);
});
