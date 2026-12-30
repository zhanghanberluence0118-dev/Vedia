import { invoke } from "@tauri-apps/api/core";
import type { Asset, Project } from "../types/vedia";
import { isTauriEnv } from "./api";
import { registerBrowserBlob, releaseBrowserBlobs } from "./browserMedia";
import { safeStem } from "./browserFiles";
import { boardCells, maxBoardBytes, splitBoard, type BoardGrid } from "./boardFrames";
import { boardPlan, type BoardSettings } from "./boardPlacement";
import { uid } from "./time";
import { useWorkbenchStore } from "../store/useWorkbenchStore";

interface ImportBoard {
  project: Project;
  selectedShotId: string | null;
  image: ImageBitmap;
  grid: BoardGrid;
  settings: BoardSettings;
  selected: readonly number[];
  signal: AbortSignal;
  progress: (done: number, total: number) => void;
  writing: () => void;
}

export function boardDirectory(reveal: boolean) {
  return invoke<string>("board_frames_directory", { reveal });
}

export async function persistFrames(files: File[], width: number, height: number, begin: () => void) {
  const bytes = files.reduce((n, file) => n + file.size, 0);
  if (!bytes || bytes > maxBoardBytes || files.length > 100)
    throw Error("每批最多 100 格、200 MB，请减少选中格数或缩小原图。");
  const payload = new Uint8Array(await new Blob(files).arrayBuffer());
  begin();
  const assets = await invoke<Asset[]>("persist_board_frames", payload, {
    headers: { "X-Vedia-Frames": String(files.length), "X-Vedia-Bytes": String(bytes) },
  });
  if (
    !Array.isArray(assets) ||
    assets.length !== files.length ||
    assets.some((a) => a.kind !== "image" || a.width !== width || a.height !== height) ||
    new Set(assets.map((a) => a.source_path)).size !== files.length
  )
    throw Error("保存的画面与预览不一致，未加入工程。请检查分镜素材文件夹。");
  return assets;
}

export async function importBoard(job: ImportBoard) {
  const { project, selectedShotId, image, grid, settings, selected, signal, progress, writing } = job;
  const state = useWorkbenchStore.getState;
  const pending: string[] = [];
  const guard = () => {
    if (signal.aborted) throw new DOMException("已取消", "AbortError");
    const current = state();
    if (current.project !== project || selectedShotId !== current.selectedShotId)
      throw Error("工程或镜头已经更改。请关闭窗口，重新选择目标。");
  };
  guard();
  const { name } = boardPlan(project, selectedShotId, selected.length, settings);
  const { width, height } = boardCells(image.width, image.height, grid)[0];
  try {
    const files = await splitBoard(image, grid, {
      name: safeStem(settings.title.trim() || name),
      selected,
      progress,
      signal,
    });
    guard();
    const assets = isTauriEnv()
      ? await persistFrames(files, width, height, () => {
          guard();
          writing();
        })
      : files.map((file): Asset => {
          const url = registerBrowserBlob(file);
          pending.push(url);
          return {
            id: uid(),
            file_name: file.name,
            source_path: url,
            thumbnail_path: url,
            kind: "image",
            duration_us: 3_000_000,
            width,
            height,
            has_audio: false,
          };
        });
    guard();
    state().placeBoardFrames(project, selectedShotId, settings, assets);
    // The project and undo/redo observer own the new URLs from here.
    pending.length = 0;
  } finally {
    releaseBrowserBlobs(pending);
  }
}
