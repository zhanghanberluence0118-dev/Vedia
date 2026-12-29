const encoder = new TextEncoder();
const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9])(?:\s*\.|$)/i;

/** Leave room for a document label and extension on 255-byte filesystems. */
export function safeStem(name: string): string {
  const clean = name
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}\u200b\ufeff\ud800-\udfff<>:"/\\|?*]/gu, "_")
    .replace(/^[.\s]+/u, "");
  let stem = "";
  let bytes = 0;
  for (const c of clean) {
    bytes += encoder.encode(c).length;
    if (bytes > 180) break;
    stem += c;
  }
  stem = stem.replace(/[.\s]+$/u, "") || "未命名";
  return reserved.test(stem.normalize("NFKC")) ? "_" + stem : stem;
}

/** Start a local download. The browser owns the save location and completion. */
export function downloadBlob(blob: Blob, fileName: string): void {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = fileName;
    link.hidden = true;
    document.body.append(link);
    link.click();
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  } finally {
    link.remove();
  }
  // WebKit can start reading after the initiating click has returned.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
