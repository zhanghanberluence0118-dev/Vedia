/** Use the modifier a physical keyboard can send on the current system. */
export const appleKeyboard =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
export function shortcutText(text: string) {
  if (appleKeyboard) return text;
  return text.replace(/([⌘⌥⇧⌃]+)(\S+)/g, (_, prefix: string, key: string) =>
    [
      prefix.includes("⌘") || prefix.includes("⌃") ? "Ctrl" : "",
      prefix.includes("⌥") ? "Alt" : "",
      prefix.includes("⇧") ? "Shift" : "",
      key,
    ]
      .filter(Boolean)
      .join("+"),
  );
}
