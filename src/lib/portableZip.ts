import {
  MAX_ARCHIVE,
  MAX_FILES,
  MAX_NAME,
  MANIFEST,
  badZip,
  checkManifestSize,
  tooLarge,
  type PortableJob,
} from "./portableIO";
import { checkPath, mediaType, pathKey } from "./portablePaths";

// Vedia writes one strict ZIP subset: UTF-8, single-disk, STORE, regular files.
// All sizes are known in advance. No descriptors, compression, extras or Zip64.
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const HEADER = 30;
const RECORD = 46;
const TRAILER = 22;
const UTF8 = 0x0800;
const MAX_DIRECTORY = 16 * 1024 * 1024;
const BLOCK = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

interface Entry {
  name: string;
  size: number;
  offset: number;
  crc: number;
  header: Uint8Array;
}

async function checksum(
  blob: Blob,
  name: string,
  job: PortableJob,
  expected?: Entry,
  document?: Uint8Array,
) {
  let crc = 0xffff_ffff;
  for (let offset = 0; offset < blob.size; offset += BLOCK) {
    const length = Math.min(BLOCK, blob.size - offset);
    let data = await job.read(blob, offset, length, name);
    // Compare the full local header, including the encoded filename. The
    // first block also contains payload, so a small file only needs one read.
    if (expected && offset === 0) {
      const { header } = expected;
      if (!header.every((byte, i) => data[i] === byte))
        badZip("「" + name + "」的文件头或路径与目录不一致");
      data = data.subarray(header.length);
    }
    for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
    if (document && expected) document.set(data, offset === 0 ? 0 : offset - expected.header.length);
    const done = offset + length === blob.size;
    if (done && expected && (crc ^ 0xffff_ffff) >>> 0 !== expected.crc)
      badZip("「" + name + "」的 CRC32 校验失败，文件可能已损坏");
    await job.advance(name, data.length, done);
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

function stamp(date: string) {
  const d = new Date(date);
  const year = d.getUTCFullYear();
  if (!(year >= 1980 && year <= 2107)) return 0x0021_0000; // 1980-01-01
  return (
    ((year - 1980) << 25) |
    ((d.getUTCMonth() + 1) << 21) |
    (d.getUTCDate() << 16) |
    (d.getUTCHours() << 11) |
    (d.getUTCMinutes() << 5) |
    (d.getUTCSeconds() >>> 1)
  );
}

function directorySize(size: number, count: number) {
  if (size < RECORD * count || size > MAX_DIRECTORY) badZip("文件目录大小异常或超过 16 MiB");
}

export async function writeZip(files: ReadonlyMap<string, Blob>, updated: string, job: PortableJob) {
  if (files.size > MAX_FILES) throw new Error("工程文件过多，请拆分后再保存。");
  return writeEntries(files, updated, job, true);
}

// A review delivery is a video with its sidecar subtitle. Keep the two names
// fixed and separate from the path policy for a portable project.
export async function writeReviewZip(
  video: Blob,
  subtitles: Blob,
  job: PortableJob,
  extension: "mp4" | "webm" = "webm",
) {
  if (extension !== "mp4" && extension !== "webm") throw Error("无法识别视频格式。");
  const files = new Map([
    ["Vedia." + extension, video],
    ["Vedia.srt", subtitles],
  ]);
  return writeEntries(files, new Date().toISOString(), job, false);
}

async function writeEntries(
  files: ReadonlyMap<string, Blob>,
  updated: string,
  job: PortableJob,
  project: boolean,
) {
  const entries = [];
  let total = 0,
    offset = 0,
    size = 0;
  for (const [name, blob] of files) {
    if (entries.length % 128 === 0) await job.checkpoint();
    if (project) checkPath(name);
    const path = encoder.encode(name);
    if (!blob.size) throw new Error("「" + name + "」没有内容。");
    entries.push({ name, blob, path, offset });
    total += blob.size;
    offset += HEADER + path.length + blob.size;
    size += RECORD + path.length;
    if (offset + size + TRAILER > MAX_ARCHIVE) tooLarge();
  }
  directorySize(size, files.size);
  job.start("pack", total, files.size);
  const when = stamp(updated);
  const parts: BlobPart[] = [];
  const table = new Uint8Array(size + TRAILER);
  const index = new DataView(table.buffer);
  let p = 0;
  for (const entry of entries) {
    const { name, path, blob } = entry;
    const crc = await checksum(blob, name, job);
    const header = new Uint8Array(HEADER + path.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, LOCAL, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, UTF8, true);
    view.setUint32(10, when, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, blob.size, true);
    view.setUint32(22, blob.size, true);
    view.setUint16(26, path.length, true);
    header.set(path, HEADER);
    // Preserve the source Blob as a part. Never concatenate media bytes into
    // a JS array, base64 string or an archive-sized ArrayBuffer.
    parts.push(header, blob);

    index.setUint32(p, CENTRAL, true);
    index.setUint16(p + 4, 0x0314, true);
    table.set(header.subarray(4, HEADER), p + 6);
    index.setUint32(p + 38, 0o100644 << 16, true);
    index.setUint32(p + 42, entry.offset, true);
    table.set(path, p + RECORD);
    p += RECORD + path.length;
  }
  index.setUint32(p, END, true);
  index.setUint16(p + 8, files.size, true);
  index.setUint16(p + 10, files.size, true);
  index.setUint32(p + 12, size, true);
  index.setUint32(p + 16, offset, true);
  parts.push(table);
  job.check();
  return new Blob(parts, { type: "application/zip" });
}

function decodeUtf8(bytes: Uint8Array, label: string) {
  try {
    return decoder.decode(bytes);
  } catch {
    badZip(label + "不是有效的 UTF-8 文本");
  }
}

async function directory(blob: Blob, job: PortableJob) {
  if (blob.size > MAX_ARCHIVE) tooLarge();
  if (blob.size < TRAILER) badZip("文件过短或不完整");
  const trailer = await job.read(blob, blob.size - TRAILER, TRAILER, "ZIP 尾记录");
  const end = new DataView(trailer.buffer);
  if (end.getUint32(0, true) !== END || end.getUint16(20, true) !== 0)
    badZip("找不到有效的 ZIP 尾记录，请选择 Vedia 保存的原始工程包");
  const count = end.getUint16(10, true);
  const size = end.getUint32(12, true);
  const start = end.getUint32(16, true);
  if (!count || count > MAX_FILES || end.getUint32(4, true) || end.getUint16(8, true) !== count)
    badZip("文件数量异常，不支持分卷或 ZIP64");
  if (start + size !== blob.size - TRAILER) badZip("文件目录越界或不完整");
  directorySize(size, count);
  const windowAt = (n: number) => job.read(blob, start + n, Math.min(BLOCK, size - n), "ZIP 文件目录");
  let bytes = await windowAt(0);
  let view = new DataView(bytes.buffer);
  const entries: Entry[] = [];
  const names = new Set<string>();
  const folders = new Set<string>();
  const media = new Set<string>();
  let base = 0,
    p = 0;
  for (let i = 0; i < count; i++) {
    if (i % 128 === 0) await job.checkpoint();
    // If the next record could cross a block boundary, slide the window
    // to that record. Even the largest directory needs only one block live.
    if (p + RECORD + MAX_NAME > bytes.length && base + bytes.length < size) {
      base += p;
      p = 0;
      bytes = await windowAt(base);
      view = new DataView(bytes.buffer);
    }
    if (p + RECORD > bytes.length || view.getUint32(p, true) !== CENTRAL) badZip("文件目录损坏");
    const version = view.getUint16(p + 6, true);
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const length = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const attributes = view.getUint32(p + 38, true);
    const mode = attributes >>> 16;
    if (flags & ~UTF8 || (version !== 10 && version !== 20) || method !== 0)
      badZip("仅支持未加密、无压缩的 Vedia 工程包");
    if (!length || view.getUint32(p + 20, true) !== length || length > MAX_ARCHIVE)
      badZip("文件为空或压缩前后大小不一致");
    if (!nameLength || nameLength > MAX_NAME || p + RECORD + nameLength > bytes.length)
      badZip("文件名过长或目录不完整");
    if (view.getUint32(p + 30, true) || view.getUint16(p + 34, true))
      badZip("不支持扩展字段、分卷或单项注释");
    if (attributes & 0x418 || mode & 0o7111 || (mode & 0xf000 && (mode & 0xf000) !== 0x8000))
      badZip("不允许目录项、符号链接或特殊文件");

    const path = bytes.subarray(p + RECORD, p + RECORD + nameLength);
    if (!flags && path.some((b) => b > 127)) badZip("非 ASCII 文件名缺少 UTF-8 标记");
    const name = decodeUtf8(path, "文件名");
    checkPath(name);
    if (name === MANIFEST) checkManifestSize(length);
    else media.add(name);
    const key = pathKey(name);
    if (names.has(key) || folders.has(key)) badZip("存在重复文件或名称冲突");
    for (let j = key.indexOf("/"); j >= 0; j = key.indexOf("/", j + 1)) {
      const parent = key.slice(0, j);
      if (names.has(parent)) badZip("文件与文件夹同名");
      folders.add(parent);
    }
    names.add(key);
    const header = new Uint8Array(HEADER + nameLength);
    new DataView(header.buffer).setUint32(0, LOCAL, true);
    header.set(bytes.subarray(p + 6, p + 32), 4);
    header.set(path, HEADER);
    entries.push({
      name,
      size: length,
      offset: view.getUint32(p + 42, true),
      crc: view.getUint32(p + 16, true),
      header,
    });
    p += RECORD + nameLength;
  }
  if (base + p !== size) badZip("目录中的文件数量与实际不一致");
  // No hidden prefix, unlisted gaps, overlapping entries or data descriptors.
  entries.sort((a, b) => a.offset - b.offset);
  let next = 0,
    total = 0;
  for (const entry of entries) {
    if (entry.offset !== next) badZip("文件位置重叠或存在未登记的内容");
    next += entry.header.length + entry.size;
    total += entry.size;
  }
  if (next !== start) badZip("文件大小越界或目录位置异常");
  return { entries, total, media };
}

export async function readZip<T>(
  blob: Blob,
  job: PortableJob,
  validate: (text: string, files: ReadonlySet<string>) => T,
) {
  const { entries, total, media } = await directory(blob, job);
  const manifest = entries.find((entry) => entry.name === MANIFEST);
  if (!manifest) badZip("缺少根目录下的 " + MANIFEST);
  job.start("unpack", total, entries.length);
  const record = (entry: Entry) =>
    blob.slice(entry.offset, entry.offset + entry.header.length + entry.size);
  const document = new Uint8Array(manifest.size);
  await checksum(record(manifest), manifest.name, job, manifest, document);

  // Reject missing and orphaned references before scanning large videos.
  const project = validate(decodeUtf8(document, "工程说明"), media);
  const files = new Map<string, Blob>();
  for (const entry of entries) {
    if (entry === manifest) continue;
    await checksum(record(entry), entry.name, job, entry);
    const start = entry.offset + entry.header.length;
    files.set(entry.name, blob.slice(start, start + entry.size, mediaType(entry.name)));
  }
  job.check();
  return { project, files };
}
