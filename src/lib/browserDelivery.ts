import { assembleEpisode } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import { safeStem } from "./browserFiles";
import { renderBrowser, type BrowserRenderOptions } from "./browserRender";
import { projectBlob } from "./projectMedia";

export async function buildReviewFile(
  project: Project,
  includeSubtitles: boolean,
  options: BrowserRenderOptions = {},
) {
  const { signal, range, onProgress } = options;
  const name = safeStem(project.name) + (range ? "-选段" : "");
  const caption = includeSubtitles
    ? (await import("./browserDocuments")).subtitles(assembleEpisode(project), range)
    : null;
  const { blob, extension } = await renderBrowser(project, projectBlob, {
    signal,
    range,
    format: options.format,
    onProgress: (percent) => onProgress?.(caption ? Math.floor(percent * 0.95) : percent),
  });
  if (!caption) return { file: blob, name: name + "." + extension };
  const [{ writeReviewZip }, { PortableJob }] = await Promise.all([
    import("./portableZip"),
    import("./portableIO"),
  ]);
  const zip = await writeReviewZip(
    blob,
    caption,
    new PortableJob({
      signal,
      onProgress: (p) => onProgress?.(95 + Math.floor((5 * p.loaded) / Math.max(1, p.total))),
    }),
    extension,
  );
  return { file: zip, name: name + "-审片.zip" };
}
