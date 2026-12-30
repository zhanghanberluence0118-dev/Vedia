import type { Project } from "../types/vedia";
import { getBrowserBlob } from "./browserMedia";
import { exampleBlob } from "./example";

/** Resolve only handles managed by this instance. Project strings are never fetch targets. */
export function projectBlob(url: string) {
  return getBrowserBlob(url) ?? exampleBlob(url);
}

export function offlineIds(project: Project) {
  return project.assets.filter((a) => a.source_path.startsWith("offline://")).map((a) => a.id);
}
