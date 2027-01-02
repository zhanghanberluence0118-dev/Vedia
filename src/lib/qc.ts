import { assembleEpisode } from "../store/useWorkbenchStore";
import type { AssembledShot, ProductionPrefs, Project, Take } from "../types/vedia";
import { cue } from "./subtitles";
import { formatTimecode } from "./time";

export type QcSeverity = "blocking" | "warning" | "info";
export type QcCategory = "media" | "picture" | "sync" | "subtitle" | "audio";

export interface QcFinding {
  id: string;
  severity: QcSeverity;
  category: QcCategory;
  label: string;
  detail: string;
  shotId?: string;
  timeUs: number;
}

export interface QcSummary {
  blocking: number;
  warning: number;
  info: number;
  total: number;
  label: string;
}

const severityRank: Record<QcSeverity, number> = { blocking: 0, warning: 1, info: 2 };
const HIGH_GAIN = 1.8;
const LOW_GAIN = 0.15;
const LONG_PICTURE_RATIO = 2.5;
const LONG_PICTURE_GAP_US = 2_000_000;

function shotLabel(shot: AssembledShot) {
  return `第 ${shot.scene_number} 场 · ${shot.title.trim() || "未命名镜头"}`;
}

function takeDuration(take: Take | null) {
  return take ? Math.max(0, take.trim_out_us - take.trim_in_us) : 0;
}

function audible(take: Take | null) {
  return !!take && !take.muted && take.volume > 0;
}

function missingAsset(assetId: string, missing: Set<string>, assets: Map<string, { source_path: string }>) {
  const asset = assets.get(assetId);
  return !asset || missing.has(assetId) || asset.source_path.startsWith("offline://");
}

function limits(prefs?: ProductionPrefs) {
  const chars = prefs?.subtitle_max_chars;
  const lines = prefs?.subtitle_max_lines;
  return {
    chars: Number.isInteger(chars) && chars! >= 8 && chars! <= 32 ? chars! : 16,
    lines: Number.isInteger(lines) && lines! >= 1 && lines! <= 4 ? lines! : 2,
  };
}

function push(
  findings: QcFinding[],
  finding: Omit<QcFinding, "id"> & { id?: string },
) {
  findings.push({
    ...finding,
    id: finding.id ?? `${finding.category}:${finding.shotId ?? "episode"}:${findings.length}`,
  });
}

export function inspectEpisode(project: Project, missing: Set<string> = new Set()): QcFinding[] {
  const shots = assembleEpisode(project);
  const findings: QcFinding[] = [];
  if (!shots.length) {
    push(findings, {
      severity: "blocking",
      category: "picture",
      label: "当前集",
      detail: "请先添加镜头",
      timeUs: 0,
    });
    return findings;
  }

  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const episodeEnd = shots.reduce((end, shot) => Math.max(end, shot.timeline_start_us + shot.duration_us), 0);
  const caption = limits(project.production);
  let cursor = 0;
  let heard = false;

  for (const [index, shot] of shots.entries()) {
    const base = { shotId: shot.shot_id, label: shotLabel(shot), timeUs: shot.timeline_start_us };
    if (shot.timeline_start_us > cursor) {
      push(findings, {
        ...base,
        severity: "warning",
        category: "picture",
        detail: `时间线在 ${formatTimecode(cursor)} 后出现 ${((shot.timeline_start_us - cursor) / 1e6).toFixed(2)} 秒空白`,
      });
    }
    if (shot.duration_us <= 0) {
      push(findings, {
        ...base,
        severity: "warning",
        category: "picture",
        detail: "镜头时长为零，成片会出现空白",
      });
    }
    cursor = Math.max(cursor, shot.timeline_start_us + Math.max(0, shot.duration_us));

    if (!shot.picture_take) {
      push(findings, {
        ...base,
        severity: "warning",
        category: "picture",
        detail: shot.voice_take ? "没有画面，成片中将留黑" : "没有画面也没有配音，成片中将留黑场",
      });
    }

    for (const [kind, take] of [
      ["画面", shot.picture_take],
      ["配音", shot.voice_take],
    ] as const) {
      if (!take) continue;
      if (missingAsset(take.asset_id, missing, assets)) {
        const asset = assets.get(take.asset_id);
        push(findings, {
          ...base,
          severity: "blocking",
          category: "media",
          detail: `${kind}文件缺失或离线 · ${asset?.file_name ?? "引用无效"}`,
        });
      }
    }

    const pictureUs = takeDuration(shot.picture_take);
    const voiceUs = takeDuration(shot.voice_take);
    if (audible(shot.voice_take) && pictureUs > 0 && voiceUs > pictureUs) {
      push(findings, {
        ...base,
        severity: "warning",
        category: "sync",
        detail: `配音超出画面 ${((voiceUs - pictureUs) / 1e6).toFixed(2)} 秒`,
      });
    } else if (
      audible(shot.voice_take) &&
      voiceUs > 0 &&
      pictureUs >= voiceUs * LONG_PICTURE_RATIO &&
      pictureUs - voiceUs >= LONG_PICTURE_GAP_US
    ) {
      push(findings, {
        ...base,
        severity: "warning",
        category: "sync",
        detail: `画面比配音长 ${((pictureUs - voiceUs) / 1e6).toFixed(2)} 秒`,
      });
    }

    if (shot.subtitle_enabled) {
      const row = cue(shot, index);
      const lines = shot.dialogue_text.trim() ? shot.dialogue_text.trim().split(/\r\n?|\n/) : [];
      const lengths = lines.map((line) => Array.from(line.replace(/\s/g, "")).length);
      if (!row.count) {
        push(findings, {
          ...base,
          severity: "info",
          category: "subtitle",
          detail: "字幕已开启，但台词为空",
        });
      }
      if (lengths.some((n) => n > caption.chars) || row.warnings.includes("单行过长")) {
        push(findings, {
          ...base,
          severity: "warning",
          category: "subtitle",
          detail: `单行超过 ${caption.chars} 字，显示时可能被截断`,
        });
      }
      if (lines.length > caption.lines || row.warnings.includes("超过两行")) {
        push(findings, {
          ...base,
          severity: "warning",
          category: "subtitle",
          detail: `字幕超过 ${caption.lines} 行`,
        });
      }
      const start = shot.timeline_start_us;
      const end = shot.timeline_start_us + shot.duration_us;
      if (start < 0 || end > episodeEnd || end <= start) {
        push(findings, {
          ...base,
          severity: "warning",
          category: "subtitle",
          detail: "字幕时间轴越界或时长无效",
        });
      }
      const previous = shots[index - 1];
      if (
        previous?.subtitle_enabled &&
        previous.dialogue_text.trim() &&
        shot.dialogue_text.trim() &&
        previous.timeline_start_us + previous.duration_us > start
      ) {
        push(findings, {
          ...base,
          severity: "warning",
          category: "subtitle",
          detail: "与上一镜字幕时间轴重叠",
        });
      }
    }

    for (const [kind, take] of [
      ["画面原声", shot.picture_take],
      ["配音", shot.voice_take],
    ] as const) {
      if (!take || take.muted) continue;
      if (take.volume >= HIGH_GAIN) {
        push(findings, {
          ...base,
          severity: "warning",
          category: "audio",
          detail: `${kind}增益过高（${Math.round(take.volume * 100)}%）`,
        });
      } else if (take.volume > 0 && take.volume <= LOW_GAIN) {
        push(findings, {
          ...base,
          severity: "warning",
          category: "audio",
          detail: `${kind}增益过低（${Math.round(take.volume * 100)}%）`,
        });
      }
    }
    if (audible(shot.voice_take) || (shot.picture_asset?.has_audio && audible(shot.picture_take)))
      heard = true;
  }

  const episode = project.episodes.find((item) => item.id === project.active_episode_id);
  for (const clip of episode?.bgm_clips ?? []) {
    if (clip.muted || clip.volume <= 0) continue;
    heard = true;
    const timeUs = Math.max(0, clip.timeline_start_us);
    if (missingAsset(clip.asset_id, missing, assets)) {
      const asset = assets.get(clip.asset_id);
      push(findings, {
        severity: "blocking",
        category: "media",
        label: "配乐",
        detail: `文件缺失或离线 · ${asset?.file_name ?? clip.label}`,
        timeUs,
      });
    }
    if (clip.volume >= HIGH_GAIN) {
      push(findings, {
        severity: "warning",
        category: "audio",
        label: "配乐",
        detail: `${clip.label} 增益过高（${Math.round(clip.volume * 100)}%）`,
        timeUs,
      });
    } else if (clip.volume <= LOW_GAIN) {
      push(findings, {
        severity: "warning",
        category: "audio",
        label: "配乐",
        detail: `${clip.label} 增益过低（${Math.round(clip.volume * 100)}%）`,
        timeUs,
      });
    }
    if (clip.timeline_start_us >= episodeEnd) {
      push(findings, {
        severity: "info",
        category: "audio",
        label: "配乐",
        detail: `${clip.label} 起点已超出片尾`,
        timeUs,
      });
    }
  }

  if (!heard) {
    push(findings, {
      severity: "warning",
      category: "audio",
      label: "当前集",
      detail: "整集没有可听的配音、原声或配乐",
      timeUs: 0,
    });
  }

  return findings.sort(
    (a, b) => severityRank[a.severity] - severityRank[b.severity] || a.timeUs - b.timeUs,
  );
}

export function summarizeQc(findings: QcFinding[]): QcSummary {
  const blocking = findings.filter((item) => item.severity === "blocking").length;
  const warning = findings.filter((item) => item.severity === "warning").length;
  const info = findings.filter((item) => item.severity === "info").length;
  const total = findings.length;
  const label = !total
    ? "质检通过"
    : [
        blocking && blocking + " 阻断",
        warning && warning + " 警告",
        info && info + " 提示",
      ]
        .filter(Boolean)
        .join(" · ");
  return { blocking, warning, info, total, label };
}

export function jumpTarget(finding: QcFinding) {
  return { shotId: finding.shotId, timeUs: Math.max(0, finding.timeUs) };
}
