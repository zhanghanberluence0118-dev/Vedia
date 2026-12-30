import type { AssetKind, Project } from "../types/vedia";
import { registerBrowserBlob, releaseBrowserBlobs } from "./browserMedia";
import { mediaSource } from "./browserMediaProbe";
import { exampleFiles } from "./example";
import { packPortable, unpackPortable, type PortableOptions } from "./portable";
import { checkManifestSize, PortableJob } from "./portableIO";
import { validateProject } from "./projectValidation";
import { projectBlob } from "./projectMedia";

export interface PendingDocument {
  project: Project;
  /** Release staged media if the caller does not adopt this project. */
  release: () => void;
}

export function bundleProject(project: Project, options: PortableOptions = {}) {
  validateProject(project);
  return packPortable(project, projectBlob, options);
}

async function readManifest(file: Blob, job: PortableJob): Promise<PendingDocument> {
  checkManifestSize(file.size);
  let project: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await job.wait(file.arrayBuffer()));
    project = JSON.parse(text);
  } catch {
    job.check();
    throw new Error("没有读到有效的工程。请选择 Vedia 工程包或 UTF-8 格式的工程文件。");
  }
  validateProject(project);
  // Desktop paths, blob handles from another tab and arbitrary URLs do not
  // convey read access in the browser. Keep edits and names for relinking.
  job.start("prepare", 0, project.assets.length);
  for (const asset of project.assets) {
    job.check();
    const bundled = await job.wait(exampleFiles(asset));
    asset.source_path = bundled?.source_path ?? "offline://asset/" + encodeURIComponent(asset.id);
    asset.thumbnail_path = bundled?.thumbnail_path ?? null;
    await job.advance(asset.file_name, 0, true);
  }
  return { project, release: () => {} };
}

/** Only expose a project after its archive, complete edit graph and media are verified. */
export async function readBrowserProject(
  file: Blob,
  options: PortableOptions = {},
): Promise<PendingDocument> {
  const job = new PortableJob(options);
  const signature = new Uint8Array(await job.wait(file.slice(0, 2).arrayBuffer()));
  if (signature[0] !== 0x50 || signature[1] !== 0x4b) return readManifest(file, job);
  const { project, files } = await unpackPortable(file, options);
  validateProject(project);
  const staged = new Map<string, string>();
  const release = () => releaseBrowserBlobs(staged.values());
  job.start("prepare", 0, files.size);
  async function attach(path: string, kind: AssetKind) {
    job.check();
    const url = staged.get(path);
    if (url) return url;
    let content: Blob;
    try {
      const blob = files.get(path)!;
      content = await job.wait(mediaSource(new File([blob], path, { type: blob.type }), kind));
    } catch {
      job.check();
      throw new Error("「" + path.slice(0, 100) + "」的内容与素材类型不符。请检查工程包中的文件。");
    }
    job.check();
    const handle = registerBrowserBlob(content);
    staged.set(path, handle);
    await job.advance(path, 0, true);
    return handle;
  }
  try {
    for (const asset of project.assets) {
      asset.source_path = await attach(asset.source_path, asset.kind);
      asset.thumbnail_path = asset.thumbnail_path ? await attach(asset.thumbnail_path, "image") : null;
    }
    job.check();
    return { project, release };
  } catch (error) {
    release();
    throw error;
  }
}
