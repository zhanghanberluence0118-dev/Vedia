// A paste is the only source of files. Never request background clipboard
// access, parse HTML or try to fetch an address copied from a website.
export function pastedPictures(data: DataTransfer | null) {
  if (!data) return;
  const files = Array.from(data.files);
  if (!files.length) {
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.some((file) => file.type.startsWith("image/"))) return files;
}

export function editingText(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest("input, textarea, [role=textbox], [contenteditable]:not([contenteditable=false])")
  );
}

export function canCopyPng() {
  try {
    return (
      typeof navigator.clipboard?.write === "function" &&
      typeof ClipboardItem === "function" &&
      (typeof ClipboardItem.supports !== "function" || ClipboardItem.supports("image/png"))
    );
  } catch {
    return false;
  }
}
