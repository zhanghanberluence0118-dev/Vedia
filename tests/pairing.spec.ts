import { expect, test } from "@playwright/test";
import { pairMediaFiles, pairingKey, shotNumberFromKey } from "../src/lib/pairing";
import { presetSize, EXPORT_PRESETS } from "../src/lib/presets";
import { resolveSafeFrameMode, safeFrameGuides } from "../src/lib/safeFrame";
import type { Project } from "../src/types/vedia";

test("短剧文件名能配对画面和配音，并识别配乐", () => {
  expect(pairingKey("S01_02_takeA.mp4")).toBe("s01-02");
  expect(pairingKey("EP01-03_voice.wav")).toBe("ep01-03");
  expect(pairingKey("镜头 4.mov")).toBe("n:4");
  expect(shotNumberFromKey("s01-02")).toBe(2);
  const result = pairMediaFiles([
    { id: "p", file_name: "S01_02_takeA.mp4", kind: "video" },
    { id: "v", file_name: "S01_02.wav", kind: "audio" },
    { id: "m", file_name: "片头配乐.mp3", kind: "audio" },
    { id: "x", file_name: "S01_09.mp4", kind: "video" },
  ]);
  expect(result.pairs).toHaveLength(1);
  expect(result.pairs[0].picture?.id).toBe("p");
  expect(result.pairs[0].voice?.id).toBe("v");
  expect(result.music.map((item) => item.id)).toEqual(["m"]);
  expect(result.unpairedPictures.map((item) => item.id)).toEqual(["x"]);
});

test("导出预设和安全框按工程画幅选择尺寸", () => {
  const project = {
    settings: { width: 1080, height: 1920, aspect: "9:16", fps: "25/1", audio_sample_rate: 48000 },
  } as Project;
  expect(EXPORT_PRESETS.map((item) => item.id)).toContain("vertical_1080");
  expect(presetSize(project, "vertical_1080", false)).toBe(0);
  expect(presetSize(project, "review_720", false)).toBe(720);
  expect(resolveSafeFrameMode("9:16")).toBe("9:16");
  expect(safeFrameGuides("9:16").some((guide) => guide.id === "social")).toBe(true);
  expect(safeFrameGuides("16:9")).toHaveLength(2);
});
