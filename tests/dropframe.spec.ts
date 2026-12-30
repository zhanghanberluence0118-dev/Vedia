import { test, expect } from "@playwright/test";
import { parseDropTimecode, formatDropTimecode, parsePosition } from "../src/lib/time";

test("NTSC 跳帧时间码仅跳过规定的帧号，保留第十分钟和整点", () => {
  for (const fps of ["29.97", "30000/1001"]) {
    expect(parsePosition("00:01:00;00", fps, 0)).toBeNull();
    expect(parsePosition("00:01:00;01", fps, 0)).toBeNull();
    expect(parsePosition("00：01：00；02", fps, 0)).toBe(60_060_000);
    expect(parsePosition("00:01:00:00", fps, 0)).toBe(60_060_000);
    expect(parseDropTimecode("00:10:00;00", fps)).toBe(17_982);
    expect(parseDropTimecode("01:00:00;00", fps)).toBe(107_892);
    expect(formatDropTimecode(3_599_996_400, fps)).toBe("01:00:00;00");
    expect(parsePosition("+00:01:00;02", fps, 0)).toBeNull();
    expect(parsePosition("24:00:00;00", fps, 0)).toBeNull();
  }
  expect(parseDropTimecode("00:01:00;03", "59.94")).toBeNull();
  expect(parseDropTimecode("00:01:00;04", "60000/1001")).toBe(3600);
  expect(parseDropTimecode("01:00:00;00", "60/1")).toBeNull();
  expect(parseDropTimecode("01:00:00;00", "24000/1001")).toBeNull();
});

test("全天每分钟的首尾标签往返转换精确到一帧", () => {
  for (const nominal of [30, 60]) {
    const rate = nominal * 1000 + "/1001";
    const digits = (n: number) => String(n).padStart(2, "0");
    let i = 0;
    for (let m = 0; m < 1440; m++) {
      const start = m % 10 ? nominal / 15 : 0;
      const min = digits(Math.floor(m / 60)) + ":" + digits(m % 60);
      const first = min + ":00;" + digits(start);
      const last = min + ":59;" + digits(nominal - 1);
      const timestamp = (frame: number) => Math.round((frame * 1_001_000) / nominal);
      if (formatDropTimecode(timestamp(i), rate) !== first || parseDropTimecode(first, rate) !== i)
        throw Error(first);
      i += nominal * 60 - start;
      if (
        formatDropTimecode(timestamp(i - 1), rate) !== last ||
        parseDropTimecode(last, rate) !== i - 1
      )
        throw Error(last);
    }
    expect(formatDropTimecode(Math.round((i * 1_001_000) / nominal), rate)).toBeNull();
  }
});
