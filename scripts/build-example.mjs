// Build an editable single-file workbench. All assets remain local when it
// is opened via file:// with no server or network connection available.
import { build } from "vite";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "dist-example");
const sample = join(root, "public", "samples", "last-train");
const result = await build({
  root,
  mode: "example",
  base: "/",
  publicDir: false,
  build: {
    write: false,
    assetsInlineLimit: 65536,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
const { output } = result;
const entry = output.find((item) => item.type === "chunk" && item.isEntry);
const page = output.find((item) => item.fileName === "index.html");
const styles = output.find((item) => item.fileName.endsWith(".css"));
if (!entry || !page || !styles || entry.imports.length || entry.dynamicImports.length) {
  throw Error("无法将工作台打包为离线单页");
}
let html = String(page.source)
  .replace(
    /<link\s+rel="stylesheet"[^>]+>/,
    () => "<style>" + String(styles.source).replace(/<\/style/gi, "<\\/style") + "</style>",
  )
  .replace(
    /<script\s+type="module"[^>]*src="[^"]*"[^>]*><\/script>/,
    () => '<script type="module">' + entry.code.replace(/<\/script/gi, "<\\/script") + "</script>",
  );
for (const file of output) {
  if (file === page || file === styles || file === entry) continue;
  if (!file.fileName.endsWith(".svg")) throw Error("离线包仍有外部依赖 " + file.fileName);
  html = html.replaceAll(
    "/" + file.fileName,
    "data:image/svg+xml;base64," + Buffer.from(file.source).toString("base64"),
  );
}
if (
  !html.includes('<script type="module">') ||
  !html.includes("<style>") ||
  html.includes("import.meta.url") ||
  /<(?:script|link)\s+[^>]*(?:src|href)="(?:\.\/|\/)/.test(html)
)
  throw Error("离线应用入口检查失败");
const license = await readFile(join(root, "public", "licenses", "Inter.txt"), "utf8");
const tags = ['<script type="text/plain" id="inter-ofl">' + license + "</script>"];
for (const folder of ["", "media", "strips"]) {
  const files = folder ? (await readdir(join(sample, folder))).sort() : ["project.vedia.json"];
  for (const file of files) {
    if (!/^[\w.]+\.(?:json|mp4|jpg|png|wav)$/.test(file)) throw Error("未知示例文件 " + file);
    const name = folder ? folder + "/" + file : file;
    const bytes = await readFile(join(sample, name));
    tags.push(
      '<script type="application/octet-stream" id="vedia-example/' +
        name +
        '">' +
        bytes.toString("base64") +
        "</script>",
    );
  }
}
html = html.replace(/<\/body>\s*<\/html>\s*$/, () => tags.join("\n") + "\n  </body>\n</html>\n");
await mkdir(out, { recursive: true });
await writeFile(join(out, "Vedia.html"), html);
console.log("dist-example/Vedia.html · " + (Buffer.byteLength(html) / 1048576).toFixed(1) + " MiB");
