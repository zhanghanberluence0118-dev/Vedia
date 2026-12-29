import type { AssetKind, Project } from "../types/vedia";
import {
  MANIFEST,
  MAX_ARCHIVE,
  MAX_FILES,
  PortableJob,
  badZip,
  checkManifestSize,
  tooLarge,
  type PortableOptions,
} from "./portableIO";
import { checkPath, mediaExtension, mediaPath, mediaType } from "./portablePaths";
import { readZip, writeZip } from "./portableZip";

export type { PortableOptions, PortableProgress } from "./portableIO";
export type PortableResolver = (url: string) => Blob | undefined | Promise<Blob | undefined>;

function identifier(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
}

function dimension(value: number) {
  return Number.isInteger(value) && value > 0 && value <= 0xffff_ffff;
}

// Check the document envelope and the fields that determine archive contents.
// The project loader also validates scenes, takes, settings and edit semantics.
function checkProject(value: unknown): asserts value is Project {
  const project = value as Project;
  if (!project || project.schema_version !== 2)
    throw new Error("便携工程仅支持 Vedia v2 工程，请保留原文件并检查工程版本。");
  const settings = project.settings;
  if (
    !identifier(project.id) ||
    typeof project.name !== "string" ||
    !identifier(project.created_at) ||
    !identifier(project.updated_at) ||
    !settings ||
    !dimension(settings.width) ||
    !dimension(settings.height) ||
    !dimension(settings.audio_sample_rate) ||
    !identifier(settings.aspect) ||
    !identifier(settings.fps) ||
    !Array.isArray(project.assets) ||
    !Array.isArray(project.episodes) ||
    !identifier(project.active_episode_id) ||
    !project.episodes.some((episode) => episode?.id === project.active_episode_id)
  )
    throw new Error("工程说明缺少有效的工程信息、画面设置、素材列表或当前集。");

  const ids = new Set<string>();
  for (const [i, asset] of project.assets.entries()) {
    if (
      !asset ||
      !identifier(asset.id) ||
      !identifier(asset.source_path) ||
      !identifier(asset.file_name) ||
      !["image", "audio", "video"].includes(asset.kind) ||
      (asset.thumbnail_path != null && !identifier(asset.thumbnail_path)) ||
      !Number.isSafeInteger(asset.duration_us) ||
      asset.duration_us < 0 ||
      (asset.width != null && !dimension(asset.width)) ||
      (asset.height != null && !dimension(asset.height)) ||
      typeof asset.has_audio !== "boolean"
    )
      throw new Error("工程说明中第 " + (i + 1) + " 项素材信息无效，请检查编号、路径、类型和时长。");
    if (ids.has(asset.id)) throw new Error("工程说明中第 " + (i + 1) + " 项素材编号重复。");
    ids.add(asset.id);
  }
}

interface Source {
  label: string;
  kind: AssetKind;
  thumbnail: boolean;
  path?: string;
}

function requests(project: Project) {
  const sources = new Map<string, Source>();
  function add(url: string, label: string, kind: AssetKind, thumbnail: boolean) {
    const prior = sources.get(url);
    if (prior) {
      if (prior.kind !== kind)
        throw new Error("「" + label + "」与另一项素材指向同一文件，但类型不一致。");
      return;
    }
    sources.set(url, { label, kind, thumbnail });
  }
  // Source images may be their own thumbnails. Resolve each original once
  // across every asset in the bin, including inactive takes and saved cuts.
  for (const a of project.assets) add(a.source_path, a.file_name, a.kind, false);
  for (const a of project.assets)
    if (a.thumbnail_path) add(a.thumbnail_path, a.file_name, "image", true);
  if (sources.size >= MAX_FILES) throw new Error("工程文件过多，请拆分后再保存。");
  return sources;
}

function missing(name: string) {
  return new Error("缺少素材「" + name.slice(0, 100) + "」，请重新连接原文件后再保存。");
}

/** Resolve only via the caller's local registry. No URL is opened here. */
export async function packPortable(
  project: Project,
  resolve: PortableResolver,
  options: PortableOptions = {},
): Promise<Blob> {
  const job = new PortableJob(options);
  checkProject(project);
  let copy: Project;
  try {
    copy = structuredClone(project);
  } catch {
    throw new Error("无法复制当前工程，请检查工程数据。");
  }
  const sources = requests(copy);
  job.start("prepare", 0, sources.size);
  // Reserve the first entry for a manifest with rewritten relative paths.
  const files = new Map<string, Blob>([[MANIFEST, new Blob()]]);
  let bytes = 0;
  for (const [url, source] of sources) {
    const { kind, label, thumbnail } = source;
    job.check();
    let blob: Blob | undefined;
    try {
      blob = await job.wait(Promise.resolve(resolve(url)));
    } catch {
      job.check();
      throw new Error(
        "无法读取「" + label.slice(0, 100) + "」" + (thumbnail ? "的缩略图" : "") + "，请检查原文件。",
      );
    }
    job.check();
    // A missing preview is recoverable. Missing originals must never be
    // silently replaced with empty files, remote URLs or offline references.
    if (blob === undefined && thumbnail) {
      await job.advance("", 0, true);
      continue;
    }
    if (!(blob instanceof Blob) || !blob.size) throw missing(label);
    bytes += blob.size;
    if (bytes > MAX_ARCHIVE) tooLarge();
    const hint = thumbnail ? url : label;
    const ext = mediaExtension(hint, blob.type, kind);
    source.path = mediaPath(files.size, label, ext, thumbnail);
    files.set(source.path, blob);
    await job.advance(source.path, 0, true);
  }
  for (const asset of copy.assets) {
    asset.source_path = sources.get(asset.source_path)!.path!;
    asset.thumbnail_path = asset.thumbnail_path
      ? (sources.get(asset.thumbnail_path)?.path ?? null)
      : null;
  }
  let document: Blob;
  try {
    document = new Blob([JSON.stringify(copy)], { type: "application/json" });
  } catch {
    throw new Error("工程说明无法保存为 JSON，请检查工程数据。");
  }
  checkManifestSize(document.size);
  files.set(MANIFEST, document);
  return writeZip(files, copy.updated_at, job);
}

function openDocument(text: string, files: ReadonlyMap<string, Blob>): Project {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    badZip("工程说明不是有效的 JSON");
  }
  checkProject(data);
  const used = new Set<string>();
  function attach(path: string, kind: AssetKind) {
    checkPath(path);
    const file = files.get(path);
    if (!file) badZip("工程说明引用的「" + path + "」不在包内");
    if (!mediaType(path)?.startsWith(kind + "/")) badZip("「" + path + "」的格式与素材类型不符");
    used.add(path);
  }
  for (const asset of data.assets) {
    attach(asset.source_path, asset.kind);
    if (asset.thumbnail_path) attach(asset.thumbnail_path, "image");
  }
  for (const path of files.keys())
    if (!used.has(path)) badZip("存在工程说明未登记的文件「" + path + "」");
  return data;
}

/** The returned project still has relative paths. Register object URLs only
 * after every checksum and the project loader's own validation have passed. */
export async function unpackPortable(
  blob: Blob,
  options: PortableOptions = {},
): Promise<{ project: Project; files: Map<string, Blob> }> {
  const job = new PortableJob(options);
  if (!(blob instanceof Blob)) badZip("请选择本地 ZIP 文件");
  return readZip(blob, job, openDocument);
}
