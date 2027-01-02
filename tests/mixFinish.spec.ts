import { expect, test } from "@playwright/test";
import { applyLoudnessGain, integratedLoudness } from "../src/lib/loudness";
import { duckGain, duckWindows, voiceAudible } from "../src/lib/ducking";
import { clampTransition, cutTransitions, transitionAt } from "../src/lib/transitions";
import { resolveCaptionStyle } from "../src/lib/captionStyle";
import { assembleEpisode, blankProject } from "../src/store/useWorkbenchStore";
import { validateProject } from "../src/lib/projectValidation";
import { shotLength } from "../src/lib/cuts";

function tone(seconds: number, amplitude: number, sampleRate = 48_000) {
  const n = Math.round(seconds * sampleRate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const sample = amplitude * Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
    left[i] = sample;
    right[i] = sample;
  }
  return { left, right, sampleRate };
}

test("综合响度对已知正弦接近理论值，增益后峰值不削波", () => {
  const { left, right, sampleRate } = tone(2, 0.1);
  const measured = integratedLoudness(left, right, sampleRate);
  expect(measured).toBeGreaterThan(-30);
  expect(measured).toBeLessThan(-10);
  const copyL = left.slice();
  const copyR = right.slice();
  const result = applyLoudnessGain(copyL, copyR, sampleRate, -14);
  expect(result.gain).toBeGreaterThan(1);
  let peak = 0;
  for (let i = 0; i < copyL.length; i++) peak = Math.max(peak, Math.abs(copyL[i]), Math.abs(copyR[i]));
  expect(peak).toBeLessThanOrEqual(0.85);
});

test("配乐闪避在对白窗口内压低，结束后恢复", () => {
  const shot = {
    shot_id: "s",
    scene_id: "c",
    scene_number: 1,
    shot_number: 1,
    title: "对白",
    dialogue_text: "你好",
    subtitle_enabled: true,
    timeline_start_us: 1_000_000,
    duration_us: 2_000_000,
    picture_take: null,
    picture_asset: null,
    voice_take: {
      id: "v",
      asset_id: "a",
      label: "配音",
      trim_in_us: 0,
      trim_out_us: 2_000_000,
      volume: 1,
      rating: "normal" as const,
      note: "",
      created_at: "",
    },
    voice_asset: {
      id: "a",
      source_path: "a.wav",
      file_name: "a.wav",
      kind: "audio" as const,
      duration_us: 2_000_000,
      width: null,
      height: null,
      has_audio: true,
      thumbnail_path: null,
    },
    review_marks: [],
  };
  expect(voiceAudible(shot)).toBe(true);
  const windows = duckWindows([shot]);
  expect(duckGain(windows, 0, 0.4)).toBeCloseTo(1);
  expect(duckGain(windows, 2_000_000, 0.4)).toBeCloseTo(0.6);
  expect(duckGain(windows, 3_400_000, 0.4)).toBeCloseTo(1);
});

test("转场不改变镜头时长，叠化权重在切点两侧连续", () => {
  const project = blankProject();
  const shot = project.episodes[0].scenes[0].shots[0];
  shot.fallback_duration_us = 2_000_000;
  shot.transition_out = { kind: "dissolve", duration_us: 300_000 };
  project.episodes[0].scenes[0].shots.push({
    ...shot,
    id: "next",
    number: 2,
    title: "下一镜",
    transition_out: undefined,
  });
  validateProject(project);
  const rows = assembleEpisode(project);
  expect(rows[0].duration_us).toBe(shotLength(shot));
  expect(rows[1].timeline_start_us).toBe(rows[0].duration_us);
  const cuts = cutTransitions(rows);
  expect(cuts).toHaveLength(1);
  const mid = transitionAt(cuts, rows[1].timeline_start_us);
  expect(mid?.outgoing).toBeCloseTo(0.5);
  expect(mid?.incoming).toBeCloseTo(0.5);
  expect(clampTransition({ kind: "fade_black", duration_us: 800_000 }, 2_000_000, 2_000_000)?.duration_us).toBe(
    500_000,
  );
});

test("旧工程缺省字段仍可通过校验，字幕样式有安全默认", () => {
  const project = blankProject();
  validateProject(project);
  expect(resolveCaptionStyle(undefined)).toBe("default");
  expect(resolveCaptionStyle("vertical_stroke")).toBe("vertical_stroke");
  const legacy = structuredClone(project);
  delete legacy.settings.loudness_lufs;
  delete legacy.settings.music_ducking;
  validateProject(legacy);
});
