import { invoke } from "@tauri-apps/api/core";
import { isTauriEnv } from "./api";
import { setSampleSheets } from "./sampleMedia";
import type { Asset, Project } from "../types/vedia";

// Only the published example can resolve paths here. Never fetch locations
// supplied by a user project. The offline build embeds exactly the same files.
const base = "./samples/last-train/";
const manifest = "project.vedia.json";
const mime: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  mp4: "video/mp4",
  wav: "audio/wav",
  json: "application/json",
};
const relative = new Map<string, string>();
const paths = new Map<string, string>();
let browserTemplate: Promise<Project> | undefined;

async function resource(name: string): Promise<Blob> {
  if (
    name !== manifest &&
    !/^(?:media|strips)\/(?:[1-7]|rain|tick|rail)\.(?:mp4|wav|png|jpg)$/.test(name)
  )
    throw Error("示例工程的素材路径无效。");
  const embedded = document.getElementById("vedia-example/" + name);
  if (embedded) {
    const data = atob(embedded.textContent ?? "");
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    return new Blob([bytes], { type: mime[name.split(".").pop()!] });
  }
  const response = await fetch(base + name);
  if (!response.ok || response.headers.get("content-type")?.includes("text/html"))
    throw Error("示例素材不完整，请重新打开 Vedia。");
  return response.blob();
}

export function hasEmbeddedExample() {
  return !!document.getElementById("vedia-example/" + manifest);
}

async function prepareBrowserTemplate() {
  const text = await (await resource(manifest)).text();
  const project: Project = JSON.parse(text);
  const files = new Set<string>();
  for (const a of project.assets) {
    files.add(a.source_path);
    if (a.thumbnail_path) files.add(a.thumbnail_path);
    if (a.kind === "video") files.add("strips/" + a.id + ".jpg");
  }
  const data = await Promise.all([...files].map(async (name) => [name, await resource(name)] as const));
  for (const [name, bytes] of data) {
    const url = URL.createObjectURL(bytes);
    relative.set(url, name);
    paths.set(name, url);
    // Drop the encoded copy once the single-file build owns a media blob.
    document.getElementById("vedia-example/" + name)?.remove();
  }
  const sheets = new Map<string, string>();
  for (const a of project.assets) {
    a.source_path = paths.get(a.source_path)!;
    if (a.thumbnail_path) a.thumbnail_path = paths.get(a.thumbnail_path) ?? null;
    if (a.kind === "video") sheets.set(a.source_path, paths.get("strips/" + a.id + ".jpg")!);
  }
  setSampleSheets(sheets);
  return project;
}

// A single bounded set of URLs belongs to the application, not to individual
// undo entries or takes. On reopening, return pristine shot data but reuse media.
export async function openExampleProject(): Promise<Project> {
  if (isTauriEnv()) {
    const project = await invoke<Project>("open_example_project");
    const sheets = new Map<string, string>();
    for (const a of project.assets) {
      if (a.kind === "video" && /^[1-7]$/.test(a.id))
        sheets.set(a.source_path, base + "strips/" + a.id + ".jpg");
    }
    setSampleSheets(sheets);
    return project;
  }
  browserTemplate ??= prepareBrowserTemplate().catch((error) => {
    browserTemplate = undefined;
    throw error;
  });
  return structuredClone(await browserTemplate);
}

export function examplePath(url: string | null) {
  return url ? relative.get(url) : undefined;
}

export async function exampleFiles(
  asset: Asset,
): Promise<Pick<Asset, "source_path" | "thumbnail_path"> | null> {
  const original = (await openExampleProject()).assets.find(
    (a) =>
      a.id === asset.id && a.kind === asset.kind && examplePath(a.source_path) === asset.source_path,
  );
  return original
    ? { source_path: original.source_path, thumbnail_path: original.thumbnail_path }
    : null;
}
