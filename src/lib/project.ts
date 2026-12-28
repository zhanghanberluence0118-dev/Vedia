import type { Episode, Marker, Project } from "../types/vedia";

export function normalizeProject(project: Project): Project {
  return {
    ...project,
    settings: {
      ...project.settings,
      export_preset: project.settings.export_preset ?? null,
    },
    episodes: project.episodes.map(normalizeEpisode),
  };
}

function normalizeEpisode(episode: Episode): Episode {
  return {
    ...episode,
    markers: (episode.markers ?? []).map(normalizeMarker),
    cuts: episode.cuts,
  };
}

function normalizeMarker(marker: Marker): Marker {
  return {
    ...marker,
    status: marker.status === "resolved" ? "resolved" : "pending",
    text: marker.text ?? "",
    time_us: Math.max(0, marker.time_us ?? 0),
    created_at: marker.created_at ?? "",
  };
}
