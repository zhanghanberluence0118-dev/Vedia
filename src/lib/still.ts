import { invoke } from "@tauri-apps/api/core";
import { assembleEpisode, useWorkbenchStore as store } from "../store/useWorkbenchStore";
import type { AssembledShot, Project } from "../types/vedia";
import { errorMessage, isTauriEnv } from "./api";
import { downloadBlob, safeStem } from "./browserFiles";
import { projectBlob } from "./projectMedia";
import { validateProject } from "./projectValidation";
import { formatTimecode, projectRate } from "./time";
import { shotAt } from "./timeline";

export function stillProblem(shot?: AssembledShot | null) {
  const a = shot?.picture_asset;
  if (!shot?.picture_take || !a || a.kind === "audio") return "播放头处没有画面";
  const path = a.source_path;
  if (!path || (isTauriEnv() ? !/^(?:\/[^/]|[a-z]:[\\/])/i.test(path) : !projectBlob(path)))
    return "当前画面缺少原片，请重新连接素材";
}

/** Use a single rational frame clock for individual stills and storyboard
 * pages, including a partial final frame and non-integral frame rates. */
export function stillClock(fps: string) {
  const [n, d] = projectRate(fps).split("/").map(Number);
  if (Math.max(n, d) > 2_147_483_647) throw Error("工程帧率无效，无法定位当前帧。");
  const unit = BigInt(d) * 1_000_000n;
  const numerator = BigInt(n);
  const at = (us: number) => Number((BigInt(us) * numerator + unit / 2n) / unit);
  const time = (index: number) => Number((BigInt(index) * unit + numerator / 2n) / numerator);
  return { at, time, n, d };
}

export function planStill(project: Project, playheadUs: number) {
  return planStills(project, [playheadUs])[0];
}

type OutputSize = { width: number; height: number };
export function planStills(
  project: Project,
  positionsUs: number[],
  output: OutputSize = project.settings,
) {
  validateProject(project);
  const { width, height } = output;
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192) ||
    width * height > 4096 ** 2
  )
    throw Error("工程尺寸无效。PNG 单边最多 8192 像素，画面总像素不能超过 4096 × 4096。");
  const shots = assembleEpisode(project);
  const clock = stillClock(project.settings.fps);
  return positionsUs.map((time) => planFrame(project, shots[shotAt(shots, time)], time, clock, output));
}

// Quantize absolute cuts and the source in point independently as in the movie.
export function positionFrame(
  shot: AssembledShot,
  playheadUs: number,
  { at, time, n, d }: ReturnType<typeof stillClock>,
) {
  const take = shot?.picture_take;
  const asset = shot?.picture_asset;
  if (!asset || !take || asset.kind === "audio") throw Error("播放头处没有可导出的画面。");
  const start = shot.timeline_start_us;
  const end = start + shot.duration_us;
  if (!Number.isSafeInteger(playheadUs) || playheadUs < start || playheadUs > end)
    throw Error("当前镜头的时间范围无效。");
  const first = at(start),
    last = at(end) - 1;
  if (last < first) throw Error("当前镜头在工程帧率下不足一帧。");
  const index = Math.min(at(playheadUs), last);
  const source = at(take.trim_in_us) + (index - first);
  const timeUs = time(index);
  const sample = Math.max(0, Math.min(take.trim_out_us / 1e6, ((source + 0.5) * d) / n) - 0.000001);
  return { asset, index, timeUs, sample };
}

function planFrame(
  project: Project,
  shot: AssembledShot,
  playheadUs: number,
  clock: ReturnType<typeof stillClock>,
  { width, height }: OutputSize,
) {
  const { asset, index, timeUs, sample } = positionFrame(shot, playheadUs, clock);
  const address = [shot.scene_number, shot.shot_number]
    .map((x) => String(x).padStart(2, "0"))
    .join("-");
  const name = safeStem(project.name) + "-" + address + "-" + String(index).padStart(6, "0") + "f.png";
  return { asset, width, height, index, timeUs, sample, name };
}

export type StillPlan = ReturnType<typeof planStill>;

export async function exportCurrentFrame() {
  const before = store.getState();
  if (before.busyLabel) return;
  const { project, playheadUs, documentSerial } = before;
  const desktop = isTauriEnv();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const label = "正在导出 PNG · 不含字幕、批注和辅助线";
  const owns = () => {
    const current = store.getState();
    return current.busyLabel === label && (desktop || current.busyAction?.cancel === cancel);
  };
  const current = () =>
    owns() && !controller.signal.aborted && store.getState().documentSerial === documentSerial;
  let stop = () => {};
  try {
    const frame = planStill(project, playheadUs);
    if (before.isPlaying || before.loopRange) before.setIsPlaying(false);
    before.setBusy(label, desktop ? undefined : { cancel });
    const details = formatTimecode(frame.timeUs) + " · " + frame.width + " × " + frame.height;
    if (desktop) {
      // The native command owns the save dialog and publishes only a new PNG.
      const path = await invoke<string | null>("export_still", {
        project,
        playheadUs,
        fileName: frame.name,
      });
      if (path && current()) before.showToast("success", "已保存当前帧 · " + details + "\n" + path);
    } else {
      stop = store.subscribe(() => {
        if (!current()) cancel();
      });
      const { renderStill } = await import("./stillBrowser");
      const png = await renderStill(frame, projectBlob, controller.signal);
      if (!current()) return;
      downloadBlob(png, frame.name);
      before.showToast("success", "已开始下载 PNG · " + details + " · 不含字幕和批注");
    }
  } catch (error) {
    if (!controller.signal.aborted && store.getState().documentSerial === documentSerial)
      before.showToast("error", errorMessage(error));
  } finally {
    stop();
    if (owns()) before.setBusy(null);
  }
}
