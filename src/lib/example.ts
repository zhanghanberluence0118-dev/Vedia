import { invoke } from "@tauri-apps/api/core";
import { isTauriEnv } from "./api";
import { setSampleSheets } from "./sampleMedia";
import type { Asset, Project } from "../types/vedia";

export const exampleNames = { "last-train": "末班车", "late-tide": "晚潮" } as const;
export type ExampleId = keyof typeof exampleNames;
export const examples = Object.keys(exampleNames) as ExampleId[];

// Only the two published examples may resolve paths here. A URL parameter,
// a project or a stale draft cannot direct an arbitrary network request.
const allowed: Record<ExampleId, RegExp> = {
  "last-train":
    /^(?:media\/(?:[1-7]\.(?:mp4|jpg)|(?:rain|tick|rail)\.(?:wav|png))|strips\/[1-7]\.jpg)$/,
  "late-tide": /^media\/(?:still[1-8]\.png|(?:surf|cabin)\.(?:wav|png))$/,
};
const base = (id: ExampleId) => "./samples/" + id + "/";
const manifest = "project.vedia.json";
const mime: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  mp4: "video/mp4",
  wav: "audio/wav",
  json: "application/json",
};
const relative = new Map<string, string>();
const bytesByUrl = new Map<string, Blob>();
const sampleSheets = new Map<string, string>();
const templates = new Map<ExampleId, Promise<Project>>();
function embedded(id: ExampleId, name: string) {
  return document.getElementById("vedia-example/" + id + "/" + name);
}
export function initialExample(): ExampleId | undefined {
  const packaged = document.documentElement.dataset.example;
  if (packaged) return examples.find((id) => id === packaged);
  const key = new URLSearchParams(location.search).get("example");
  if (key === null) return;
  return key === "" ? "last-train" : examples.find((id) => id === key);
}

async function resource(id: ExampleId, name: string): Promise<Blob> {
  if (name !== manifest && !allowed[id].test(name)) throw Error("示例工程的素材路径无效。");
  const entry = embedded(id, name);
  if (entry) {
    const data = atob(entry.textContent ?? "");
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    return new Blob([bytes], { type: mime[name.split(".").pop()!] });
  }
  const missing = "示例素材不完整，请重新打开 Vedia。";
  if (document.documentElement.dataset.example) throw Error(missing);
  const response = await fetch(base(id) + name);
  if (!response.ok || response.headers.get("content-type")?.includes("text/html")) throw Error(missing);
  return response.blob();
}

async function prepareBrowserTemplate(id: ExampleId) {
  const text = await (await resource(id, manifest)).text();
  const project: Project = JSON.parse(text);
  const files = new Set<string>();
  for (const a of project.assets) {
    files.add(a.source_path);
    if (a.thumbnail_path) files.add(a.thumbnail_path);
    if (a.kind === "video") files.add("strips/" + a.id + ".jpg");
  }
  const data = await Promise.all(
    [...files].map(async (name) => [name, await resource(id, name)] as const),
  );
  const paths = new Map<string, string>();
  for (const [name, bytes] of data) {
    const url = URL.createObjectURL(bytes);
    relative.set(url, id + "/" + name);
    bytesByUrl.set(url, bytes);
    paths.set(name, url);
    // Drop the encoded copy once the single-file build owns a media blob.
    embedded(id, name)?.remove();
  }
  for (const a of project.assets) {
    a.source_path = paths.get(a.source_path)!;
    if (a.thumbnail_path) a.thumbnail_path = paths.get(a.thumbnail_path) ?? null;
    if (a.kind === "video") sampleSheets.set(a.source_path, paths.get("strips/" + a.id + ".jpg")!);
  }
  setSampleSheets(sampleSheets);
  return project;
}

// A bounded set of URLs belongs to the application, not to individual undo
// entries. Opening a sample again returns pristine shot data and reuses media.
export async function openExampleProject(id: ExampleId = "last-train"): Promise<Project> {
  if (!examples.includes(id)) throw Error("找不到该示例工程。");
  if (isTauriEnv()) {
    const project = await invoke<Project>("open_example_project", { example: id });
    const sheets = new Map<string, string>();
    for (const a of project.assets) {
      if (a.kind === "video" && /^[1-7]$/.test(a.id))
        sheets.set(a.source_path, base(id) + "strips/" + a.id + ".jpg");
    }
    setSampleSheets(sheets);
    return project;
  }
  let template = templates.get(id);
  if (!template) {
    template = prepareBrowserTemplate(id).catch((error) => {
      templates.delete(id);
      throw error;
    });
    templates.set(id, template);
  }
  return structuredClone(await template);
}

export function exampleBlob(url: string) {
  return bytesByUrl.get(url);
}
export function examplePath(url: string | null) {
  return url ? relative.get(url) : undefined;
}

export async function exampleFiles(
  asset: Asset,
): Promise<Pick<Asset, "source_path" | "thumbnail_path"> | null> {
  const id = examples.find(
    (id) =>
      asset.source_path.startsWith(id + "/") &&
      allowed[id].test(asset.source_path.slice(id.length + 1)),
  );
  if (!id) return null;
  const original = (await openExampleProject(id)).assets.find(
    (a) =>
      a.id === asset.id && a.kind === asset.kind && examplePath(a.source_path) === asset.source_path,
  );
  return original
    ? { source_path: original.source_path, thumbnail_path: original.thumbnail_path }
    : null;
}

/** A cover is one existing frame. Opening the project window must not
 * initialize a second episode or allocate its videos and waveforms. */
export function exampleCover(id: ExampleId) {
  const name = id === "last-train" ? "media/1.jpg" : "media/still3.png";
  const path = id + "/" + name;
  for (const [url, source] of relative) if (source === path) return url;
  const inline = embedded(id, name)?.textContent;
  if (inline) return "data:" + mime[name.split(".").pop()!] + ";base64," + inline;
  return document.documentElement.dataset.example ? null : base(id) + name;
}
