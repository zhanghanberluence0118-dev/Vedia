import { assembleEpisode } from "../store/useWorkbenchStore";
import type { Marker, Project } from "../types/vedia";
import { formatTimecode, uid } from "./time";

export function episodeMarkers(project: Project): Marker[] {
  const ep = project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  return [...(ep?.markers ?? [])].sort((a, b) => a.time_us - b.time_us);
}

export function newMarker(timeUs: number, text = ""): Marker {
  return {
    id: uid(),
    time_us: Math.max(0, Math.round(timeUs)),
    text,
    status: "pending",
    created_at: new Date().toISOString(),
  };
}

export function markerStatusLabel(status: Marker["status"]): string {
  return status === "resolved" ? "已解决" : "待改";
}

export function reviewExportItems(project: Project) {
  const shots = assembleEpisode(project);
  const markers = episodeMarkers(project).map((marker) => ({
    kind: "marker" as const,
    id: marker.id,
    time_us: marker.time_us,
    timecode: formatTimecode(marker.time_us),
    status: marker.status,
    status_label: markerStatusLabel(marker.status),
    text: marker.text,
  }));
  const notes = shots.flatMap((shot) =>
    (shot.review_marks ?? []).map((mark) => {
      const time = shot.timeline_start_us + Math.min(shot.duration_us - 1, Math.max(0, mark.offset_us));
      return {
        kind: "review" as const,
        id: mark.id,
        time_us: time,
        timecode: formatTimecode(time),
        status: mark.resolved ? ("resolved" as const) : ("pending" as const),
        status_label: mark.resolved ? "已解决" : "待改",
        text: mark.text,
        shot: shot.title,
      };
    }),
  );
  return [...markers, ...notes].sort((a, b) => a.time_us - b.time_us);
}

export function reviewMarkdown(project: Project): string {
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const items = reviewExportItems(project);
  const lines = [`# 审片意见 · ${project.name} · ${ep?.title ?? "本集"}`, ""];
  for (const item of items) {
    lines.push(`- [${item.status_label}] \`${item.timecode}\` ${item.text.replace(/\n/g, " ")}`);
  }
  return lines.join("\n") + "\n";
}

export function reviewJson(project: Project): string {
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  return JSON.stringify(
    {
      schema_version: project.schema_version,
      project: project.name,
      episode: ep?.title ?? "本集",
      items: reviewExportItems(project),
    },
    null,
    2,
  );
}

export function downloadText(filename: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
