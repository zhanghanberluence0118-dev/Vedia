import type { Asset } from "../types/vedia";

// Keep bundled previews outside the v2 document. An unrelated clip named
// "1.mp4", including a relink of a sample take, must never inherit its sheet.
const sheets = new Map<string, string>();

export function sampleSheet(asset: Asset | null | undefined): string | null {
  return asset ? (sheets.get(asset.source_path) ?? null) : null;
}

export function setSampleSheets(images: ReadonlyMap<string, string>) {
  sheets.clear();
  for (const [source, sheet] of images) sheets.set(source, sheet);
}
