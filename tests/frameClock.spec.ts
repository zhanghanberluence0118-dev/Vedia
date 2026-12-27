import { test, expect } from "@playwright/test";
import { frameUs, nearestFrame, parsePosition } from "../src/lib/time";
import { markFrame } from "../src/lib/transport";

test("半帧向后取整，保持导出、标记和定位一致", () => {
  expect(parsePosition("0.250", "30/1", 0)).toBe(266667);
  expect(parsePosition("+1f", "30/1", 250000)).toBe(300000);
  expect(markFrame({}, "in", 250000, 2e6, "30/1")).toEqual({ startUs: 266667 });
  expect(markFrame({}, "out", 125000, 2e6, "60/1")).toEqual({ endUs: 150000 });
  for (const rate of [
    "24000/1001",
    "24/1",
    "25/1",
    "30000/1001",
    "30/1",
    "50/1",
    "60000/1001",
    "60/1",
  ]) {
    const [n, d] = rate.split("/").map(Number);
    const frame = frameUs(rate);
    const end = Math.ceil((6 * 3600 * n) / d);
    for (let i = 0; i < end; i += 113) {
      const t = Math.floor(((2 * i + 1) * d * 500000) / n);
      for (let us = t - 1; us <= t + 1; us++) {
        const expected = Math.floor((us * n + 500000 * d) / (d * 1e6));
        if (nearestFrame(us, frame) !== expected) throw Error(rate + " @ " + us);
      }
    }
  }
});
