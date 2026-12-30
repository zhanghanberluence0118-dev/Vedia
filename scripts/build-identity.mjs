// Derive small marks and lockups from the same contour as the editor.
// Stage the desktop icon set elsewhere, so Tauri's unrelated targets never
// end up in the repository and an interrupted run preserves the current set.
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFile(join(root, path), "utf8");
const mark = await read("src/assets/mark.svg");
const word = await read("src/assets/wordmark.svg");
const body = (source) =>
  source
    .trim()
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>$/, "")
    .trim();
const glyph = body(mark);
const contour = glyph.match(/^<path d="([^"]+)"\s*\/>$/)?.[1];
const paper = mark.match(/fill="(#[\da-f]{6})"/)?.[1];
if (!contour || !paper || !word.includes('fill="' + paper + '"'))
  throw Error("请检查单标轮廓和字标填色。");
const ink = "#111113";
const favicon = mark
  .replace(paper, ink)
  .replace(
    glyph,
    "<style>@media (prefers-color-scheme:dark){path{fill:" + paper + "}}</style>\n" + glyph,
  );
function lockup(color) {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 523 169" width="523" height="169" fill="' +
    color +
    '" fill-rule="evenodd">\n' +
    '<g transform="translate(0 4) scale(1.69)">' +
    glyph +
    "</g>\n" +
    '<g transform="translate(193 34) scale(1.493)">' +
    body(word) +
    "</g>\n</svg>\n"
  );
}
const master = "src/assets/vedia.svg";
const icon = (await read(master)).replace(
  /<path d="[^"]+" fill="url\(#g0\)"/,
  '<path d="' + contour + '" fill="url(#g0)"',
);
if (!icon.includes('d="' + contour + '"')) throw Error("应用图标缺少单标图层。");
const outputs = new Map([
  [master, icon],
  ["src/assets/favicon.svg", favicon],
  ["docs/brand/vedia-paper.svg", lockup(paper)],
  ["docs/brand/vedia-ink.svg", lockup(ink)],
]);
const temp = await mkdtemp(join(tmpdir(), "vedia-icons-"));
try {
  const svg = join(temp, "vedia.svg");
  await writeFile(svg, icon);
  const cli = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
  execFileSync(process.execPath, [cli, "icon", svg, "--output", temp], { cwd: root, stdio: "pipe" });
  for (const file of [
    "icon.icns",
    "icon.ico",
    "icon.png",
    "32x32.png",
    "128x128.png",
    "128x128@2x.png",
  ]) {
    outputs.set("src-tauri/icons/" + file, await readFile(join(temp, file)));
  }
  // The home screen supplies its own mask. Give it an opaque, full-bleed
  // background and the bare contour, without the desktop icon's outer rim.
  const touch = join(temp, "touch.svg");
  await writeFile(
    touch,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="1024" height="1024">' +
      '<rect width="128" height="128" fill="' +
      ink +
      '"/><g fill="' +
      paper +
      '" transform="translate(14 15)">' +
      glyph +
      "</g></svg>",
  );
  execFileSync(process.execPath, [cli, "icon", touch, "--output", temp, "--png", "180"], {
    cwd: root,
    stdio: "pipe",
  });
  outputs.set("src/assets/touch-icon.png", await readFile(join(temp, "180x180.png")));
} finally {
  await rm(temp, { recursive: true, force: true });
}
if (!process.argv.includes("--check")) await mkdir(join(root, "docs/brand"), { recursive: true });
const changed = [];
for (const [name, contents] of outputs) {
  const path = join(root, name);
  const existing = await readFile(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing?.equals(Buffer.from(contents))) continue;
  changed.push(name);
  if (!process.argv.includes("--check")) await writeFile(path, contents);
}
if (changed.length && process.argv.includes("--check"))
  throw Error("以下标记与当前母版不一致，请运行 npm run build:identity\n" + changed.join("\n"));
console.log("已核对 " + outputs.size + " 份 Vedia 标记，更新 " + changed.length + " 份。");
