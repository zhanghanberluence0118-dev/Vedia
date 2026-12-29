import type { AssetKind } from "../types/vedia";
import { badZip, MANIFEST, MAX_NAME } from "./portableIO";

// File extensions are data, never taken from a project as arbitrary suffixes.
// Keep active content and executable names out of a Finder-extractable archive.
const types = new Map(
  Object.entries({
    mp4: "video/mp4",
    mov: "video/quicktime",
    m4v: "video/x-m4v",
    webm: "video/webm",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
    mpg: "video/mpeg",
    mpeg: "video/mpeg",
    ogv: "video/ogg",
    m2ts: "video/mp2t",
    mts: "video/mp2t",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    bmp: "image/bmp",
    avif: "image/avif",
    gif: "image/gif",
    heic: "image/heic",
    heif: "image/heif",
    tif: "image/tiff",
    tiff: "image/tiff",
    wav: "audio/wav",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    aac: "audio/aac",
    flac: "audio/flac",
    ogg: "audio/ogg",
    opus: "audio/opus",
    weba: "audio/webm",
    aif: "audio/aiff",
    aiff: "audio/aiff",
    oga: "audio/ogg",
    caf: "audio/x-caf",
  }),
);
const invalid = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\u200b\u2215\ufeff\ud800-\udfff<>:"/\\|?*%#]/u;
const device = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9])(?:\s*\.|$)/i;
const encoder = new TextEncoder();

function extension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function mediaType(path: string) {
  return types.get(extension(path));
}

export function mediaExtension(file: string, type: string, kind: AssetKind, source: string) {
  // Renamed takes can have descriptive labels without an extension. A
  // relative source path still identifies the original even for untyped Blobs.
  for (const hint of [file, source]) {
    const candidate = extension(hint);
    if (types.get(candidate)?.startsWith(kind + "/")) return candidate;
  }
  const mime = type.split(";")[0].trim().toLowerCase();
  for (const [ext, known] of types) if (known === mime && known.startsWith(kind + "/")) return ext;
  if (kind === "audio" && mime === "audio/x-wav") return "wav";
  if (kind === "image" && mime === "image/jpg") return "jpg";
  throw new Error("无法确定「" + file.slice(0, 100) + "」的媒体格式，请重新添加原文件。");
}

function safeStem(file: string) {
  const base = file.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  const stem = (dot < 0 ? base : base.slice(0, dot)).normalize("NFC");
  let result = "",
    size = 0;
  for (const character of stem) {
    const value = invalid.test(character.normalize("NFKC")) ? "_" : character;
    size += encoder.encode(value).length;
    if (size > 112) break;
    result += value;
  }
  return result.replace(/^[. ]+|[. ]+$/g, "") || "未命名";
}

export function mediaPath(index: number, file: string, ext: string, thumbnail: boolean) {
  const number = String(index).padStart(6, "0");
  return (
    (thumbnail ? "media/thumbnails/" + number : "media/" + number + "-" + safeStem(file)) + "." + ext
  );
}

// Some filesystems ignore joining characters and variation selectors in
// comparisons. Keep them in emoji names, but guard their folded form too.
function folded(path: string) {
  return path.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
}

// The desktop reader resolves relative paths only inside media/.
export function checkPath(path: string) {
  if (path === MANIFEST) return;
  if (!path.startsWith("media/") || encoder.encode(path).length > MAX_NAME)
    badZip("存在工程目录之外的文件或过长的文件名");
  const parts = path.split("/");
  if (parts.length > 8) badZip("素材目录层级过多");
  for (const actual of parts) {
    const part = folded(actual);
    if (
      !part ||
      invalid.test(actual) ||
      invalid.test(part) ||
      part.startsWith(".") ||
      /[. ]$/.test(part) ||
      device.test(part) ||
      encoder.encode(actual).length > 220
    )
      badZip("素材路径包含不安全的目录、字符或保留文件名");
  }
  if (!mediaType(path)) badZip("存在不支持的素材文件格式");
}

export function pathKey(path: string) {
  return folded(path).toUpperCase();
}
