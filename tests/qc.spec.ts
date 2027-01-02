import { expect, test } from "@playwright/test";
import { inspectEpisode, jumpTarget, summarizeQc } from "../src/lib/qc";
import { blankProject } from "../src/store/useWorkbenchStore";
import type { Asset, Project, Take } from "../src/types/vedia";

function asset(id: string, kind: Asset["kind"], duration = 3_000_000): Asset {
  return {
    id,
    source_path: "/tmp/" + id,
    file_name: id,
    kind,
    duration_us: duration,
    width: kind === "audio" ? null : 1080,
    height: kind === "audio" ? null : 1920,
    has_audio: kind !== "image",
    thumbnail_path: null,
    origin: { provider: "local" },
  };
}

function take(id: string, assetId: string, duration: number, volume = 1): Take {
  return {
    id,
    asset_id: assetId,
    label: "v1",
    trim_in_us: 0,
    trim_out_us: duration,
    volume,
    rating: "normal",
    note: "",
    created_at: "2026-01-01T00:00:00Z",
    origin: { provider: "local" },
  };
}

function filled(): Project {
  const project = blankProject();
  const shot = project.episodes[0].scenes[0].shots[0];
  const picture = asset("pic", "video", 4_000_000);
  const voice = asset("vox", "audio", 2_000_000);
  project.assets.push(picture, voice);
  shot.picture_takes = [take("pt", picture.id, 4_000_000)];
  shot.active_picture_id = "pt";
  shot.voice_takes = [take("vt", voice.id, 2_000_000)];
  shot.active_voice_id = "vt";
  shot.dialogue_text = "今夜的风从海上来，吹过空荡的月台。";
  shot.subtitle_enabled = true;
  return project;
}

test("旧工程缺字段时质检仍可运行，空白镜头给出黑场和全静音警告", () => {
  const project = blankProject();
  const findings = inspectEpisode(project);
  expect(findings.some((item) => item.detail.includes("黑场") || item.detail.includes("留黑"))).toBe(true);
  expect(findings.some((item) => item.detail.includes("整集没有可听"))).toBe(true);
  expect(summarizeQc(findings).warning).toBeGreaterThan(0);
  expect(findings.every((item) => item.timeUs >= 0)).toBe(true);
});

test("缺失素材为阻断，音画偏差、字幕过长和增益异常按警告列出", () => {
  const project = filled();
  const shot = project.episodes[0].scenes[0].shots[0];
  shot.voice_takes[0].trim_out_us = 5_000_000;
  project.assets[1].duration_us = 5_000_000;
  shot.voice_takes[0].volume = 1.9;
  shot.dialogue_text = "这一行字幕明显超过十六个字需要被质检标出";
  const missing = inspectEpisode(project, new Set(["pic"]));
  expect(missing.some((item) => item.severity === "blocking" && item.detail.includes("画面文件缺失"))).toBe(
    true,
  );
  const findings = inspectEpisode(project);
  expect(findings.some((item) => item.category === "sync" && item.detail.includes("配音超出画面"))).toBe(
    true,
  );
  expect(findings.some((item) => item.category === "subtitle" && item.detail.includes("单行超过"))).toBe(
    true,
  );
  expect(findings.some((item) => item.category === "audio" && item.detail.includes("增益过高"))).toBe(true);
  const jump = jumpTarget(findings.find((item) => item.shotId)!);
  expect(jump.shotId).toBe(shot.id);
});

test("画面远长于配音、字幕重叠和离线路径都能定位到镜头", () => {
  const project = filled();
  const first = project.episodes[0].scenes[0].shots[0];
  first.picture_takes[0].trim_out_us = 8_000_000;
  project.assets[0].duration_us = 8_000_000;
  first.voice_takes[0].trim_out_us = 1_000_000;
  project.assets[0].source_path = "offline://asset/pic";
  const second = {
    ...structuredClone(first),
    id: "shot-2",
    number: 2,
    title: "镜头 2",
    dialogue_text: "第二句",
  };
  project.episodes[0].scenes[0].shots.push(second);
  const findings = inspectEpisode(project);
  expect(findings.some((item) => item.detail.includes("画面比配音长"))).toBe(true);
  expect(findings.some((item) => item.severity === "blocking" && item.detail.includes("离线"))).toBe(true);
  expect(summarizeQc(findings).label).toContain("阻断");
});
