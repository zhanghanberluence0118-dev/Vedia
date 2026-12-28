import { locateMark, type ReviewItem } from "./director";
import { episodeMix, trackAudible } from "./audioMix";
import { assembleEpisode } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";

export interface Issue {
  label: string;
  detail: string;
  shotId?: string;
  missingId?: string;
  blocking?: boolean;
  review?: ReviewItem;
}

export function reviewEpisode(project: Project, missing: Set<string>): Issue[] {
  const shots = assembleEpisode(project);
  if (!shots.length) return [{ label: "当前集", detail: "请先添加镜头", blocking: true }];
  const issues: Issue[] = [];
  for (const s of shots) {
    const base = { shotId: s.shot_id, label: `第 ${s.scene_number} 场 · ${s.title}` };
    if (!s.picture_take) issues.push({ ...base, detail: "没有画面，成片中将留黑" });
    for (const [kind, take, asset] of [
      ["画面", s.picture_take, s.picture_asset],
      ["配音", s.voice_take, s.voice_asset],
    ] as const) {
      if (!take) continue;
      if (!asset || missing.has(take.asset_id)) {
        issues.push({
          ...base,
          detail: `${kind}文件缺失 · ${asset?.file_name ?? "引用无效"}`,
          blocking: true,
          missingId: asset?.id,
        });
      } else if (take.rating === "rejected") {
        issues.push({ ...base, detail: `${kind}仍在使用已淘汰的 ${take.label}` });
      }
    }
    const pending = s.review_marks.filter((m) => !m.resolved).map((m) => locateMark(s, m));
    if (pending.length) {
      const redo = pending.filter((item) => item.mark.redo).length;
      const stale = pending.filter((item) => item.reason).length;
      issues.push({
        ...base,
        detail: [
          pending.length + " 条未解决批注",
          redo && redo + " 条待补镜",
          stale && stale + " 条待复核",
        ]
          .filter(Boolean)
          .join(" · "),
        review: pending.find((item) => item.reason) ?? pending[0],
      });
    }
    const voice = s.voice_take;
    if (voice && voice.trim_out_us - voice.trim_in_us > s.duration_us) {
      const cut = (voice.trim_out_us - voice.trim_in_us - s.duration_us) / 1e6;
      issues.push({ ...base, detail: `配音尾部有 ${cut.toFixed(2)} 秒超出画面，将被截断` });
    }
    if (s.dialogue_text.trim() && !voice && !s.subtitle_enabled) {
      issues.push({ ...base, detail: "台词没有配音，字幕也已关闭" });
    }
  }
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  const end = shots.length
    ? shots[shots.length - 1].timeline_start_us + shots[shots.length - 1].duration_us
    : 0;
  const mix = episodeMix(ep);
  for (const b of ep?.bgm_clips ?? []) {
    if (b.muted || !trackAudible(mix, mix.bgm)) continue;
    if (b.timeline_start_us >= end)
      issues.push({ label: "配乐", detail: b.label + " 起点已超出片尾，无法听到" });
    if (!assets.has(b.asset_id) || missing.has(b.asset_id))
      issues.push({
        label: "配乐",
        detail: `文件缺失 · ${b.label}`,
        blocking: true,
        missingId: assets.get(b.asset_id)?.id,
      });
  }
  return issues.sort((a, b) => Number(!!b.blocking) - Number(!!a.blocking));
}

export function requiredSourceLength(project: Project, id: string) {
  let end = 0;
  // Relinking changes a shared asset for live edits and every saved cut.
  for (const ep of project.episodes.flatMap((e) => [e, ...(e.cuts ?? [])])) {
    for (const clip of ep.bgm_clips)
      if (clip.asset_id === id) end = Math.max(end, clip.trim_out_us);
    for (const scene of ep.scenes)
      for (const shot of scene.shots) {
        for (const take of [...shot.picture_takes, ...shot.voice_takes])
          if (take.asset_id === id) end = Math.max(end, take.trim_out_us);
      }
  }
  return end;
}
