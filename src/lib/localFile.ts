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
    let fallback: number | undefined;
    function cleanup() {
      window.clearTimeout(fallback);
      signal.removeEventListener("abort", cancel);
      window.removeEventListener("focus", focus);
      input.removeEventListener("change", change);
      input.removeEventListener("cancel", cancel);
      input.remove();
    }
    function change() {
      const selected = Array.from(input.files ?? []);
      cleanup();
      resolve(multiple ? selected : selected.slice(0, 1));
    }
    function cancel() {
      cleanup();
      resolve([]);
    }
    function focus() {
      // Older WebKit returns focus without a cancel event. Give the actual
      // change event a turn to arrive before interpreting an empty FileList.
      window.clearTimeout(fallback);
      fallback = window.setTimeout(change, 1000);
    }
    signal.addEventListener("abort", cancel, { once: true });
    input.addEventListener("change", change);
    input.addEventListener("cancel", cancel);
    window.addEventListener("focus", focus);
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
