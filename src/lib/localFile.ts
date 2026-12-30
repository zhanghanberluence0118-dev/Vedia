// Create and open the input in the original user gesture, before awaiting a
// module import. A fresh input also lets the user choose the same file again.
export function chooseLocalFiles(
  accept: string,
  multiple: boolean,
  signal: AbortSignal,
  failure = "无法打开文件选择器，请再次点按打开。",
) {
  if (signal.aborted) return Promise.resolve<File[]>([]);
  return new Promise<File[]>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.accept = accept;
    input.hidden = true;
    const hasCancel = "oncancel" in input;
    let fallback: number | undefined;
    function cleanup() {
      window.clearTimeout(fallback);
      signal.removeEventListener("abort", cancel);
      window.removeEventListener("focus", focus);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("pointerdown", change, true);
      window.removeEventListener("keydown", interact, true);
      input.removeEventListener("change", change);
      input.removeEventListener("cancel", cancel);
      input.remove();
    }
    function change() {
      try {
        const selected = Array.from(input.files ?? []);
        resolve(multiple ? selected : selected.slice(0, 1));
      } catch {
        reject(new Error("无法读取选中的文件，请重新选择。"));
      } finally {
        cleanup();
      }
    }
    function cancel() {
      cleanup();
      resolve([]);
    }
    function focus() {
      // Legacy WebKit returns focus without firing cancel. In newer pickers
      // focus can arrive while the user is still choosing files.
      window.clearTimeout(fallback);
      fallback = window.setTimeout(() => {
        if (!hasCancel || input.files?.length) change();
      }, 1000);
    }
    function interact(event: KeyboardEvent) {
      if (event.repeat || event.isComposing || ["Alt", "Control", "Shift", "Meta"].includes(event.key))
        return;
      change();
    }
    signal.addEventListener("abort", cancel, { once: true });
    input.addEventListener("change", change);
    input.addEventListener("cancel", cancel);
    window.addEventListener("focus", focus);
    window.addEventListener("pagehide", cancel);
    // Even if a host omits both change and cancel, returning to the editor
    // must not leave an invisible pending picker blocking the next command.
    window.addEventListener("pointerdown", change, true);
    window.addEventListener("keydown", interact, true);
    (document.activeElement?.closest("dialog[open]") ?? document.body).append(input);
    try {
      // WebKit can cancel showPicker() on a hidden input. A direct click
      // preserves the originating activation on both Safari and Chromium.
      if (navigator.userActivation?.isActive === false) throw new Error();
      input.click();
    } catch {
      cleanup();
      reject(new Error(failure));
    }
  });
}
