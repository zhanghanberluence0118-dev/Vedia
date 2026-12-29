import { requestDeleteShots } from "./commands";
import { assembleEpisode, useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { seekFrames, seekShot, seekTo, togglePlayback } from "./monitor";
import { episodeLength } from "./transport";
import { frameUs } from "./time";
import { selectedShot } from "./shotSelection";
import { shotAt } from "./timeline";

function trimSide(left: boolean) {
  const state = store.getState();
  const { project, playheadUs } = state;
  const shots = assembleEpisode(project);
  const shot = shots[shotAt(shots, playheadUs)];
  state.setIsPlaying(false);
  const take = shot?.picture_take;
  if (!take || playheadUs >= shot.timeline_start_us + shot.duration_us) return;
  const offset = playheadUs - shot.timeline_start_us;
  const end = Math.min(shot.duration_us, offset + Math.round(frameUs(project.settings.fps)));
  // The frame under the playhead belongs to the kept side for both Q and W.
  if ((left ? shot.duration_us - offset : end) < 100000) {
    state.showToast("info", "请至少保留 0.1 秒画面");
    return;
  }
  state.updateTake(
    shot.shot_id,
    "picture",
    take.id,
    left ? { trim_in_us: take.trim_in_us + offset } : { trim_out_us: take.trim_in_us + end },
  );
  state.selectShot(shot.shot_id, left);
}

export const takeKeys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
type TakeKey = (typeof takeKeys)[number];
export function pictureCommand(key: string) {
  return takeKeys.includes(key as TakeKey) ? (`take-${key as TakeKey}` as const) : undefined;
}
function selectPicture(index: number) {
  const state = store.getState();
  const shot = selectedShot(state.project, state.selectedShotId);
  const take = shot?.picture_takes[index];
  if (shot && take) state.activateTake(shot.id, "picture", take.id);
}
const pictureActions = Object.fromEntries(
  takeKeys.map((key, index) => [pictureCommand(key), () => selectPicture(index)]),
) as Record<`take-${TakeKey}`, () => void>;

export const editActions = {
  ...pictureActions,
  undo: () => store.getState().undo(),
  redo: () => store.getState().redo(),
  duplicate: () => {
    const s = store.getState();
    s.duplicateShots(s.selectedShotIds);
  },
  remove: () => requestDeleteShots(store.getState().selectedShotIds),
  split: () => store.getState().splitAtPlayhead(),
  join: () => store.getState().joinAtPlayhead(),
  "trim-start": () => trimSide(true),
  "trim-end": () => trimSide(false),
  "mark-in": () => store.getState().setMark("in"),
  "mark-out": () => store.getState().setMark("out"),
  "mark-clear": () => store.getState().setMark("clear"),
  "play-marked": () => store.getState().playMarked(),
  play: togglePlayback,
  rewind: () => store.getState().shuttle(-1),
  pause: () => store.getState().setIsPlaying(false),
  forward: () => store.getState().shuttle(1),
  "go-start": () => seekTo(0),
  "go-end": () => seekTo(episodeLength(assembleEpisode(store.getState().project))),
  "previous-shot": () => seekShot(-1, "selection"),
  "next-shot": () => seekShot(1, "selection"),
  "previous-frame": () => seekFrames(-1),
  "next-frame": () => seekFrames(1),
  "back-ten": () => seekFrames(-10),
  "skip-ten": () => seekFrames(10),
} as const;

export type EditAction = keyof typeof editActions;

// Text editing, modifier keys and context-sensitive controls are handled by
// the calling view. Let long presses repeat only for frame/shot navigation.
export function editingKey(e: KeyboardEvent): EditAction | undefined {
  switch (e.code) {
    case "Comma":
      return e.shiftKey ? "back-ten" : "previous-frame";
    case "Period":
      return e.shiftKey ? "skip-ten" : "next-frame";
    case "Home":
      return "go-start";
    case "End":
      return "go-end";
    case "Space":
      return e.shiftKey ? "play-marked" : "play";
    case "KeyQ":
      return "trim-start";
    case "KeyW":
      return "trim-end";
  }
  if (e.key === "ArrowLeft") return "previous-shot";
  if (e.key === "ArrowRight") return "next-shot";
  if (e.shiftKey) return;
  if (/^[1-9]$/.test(e.key)) return pictureCommand(e.key);
  if (e.key === "Delete" || e.key === "Backspace") return "remove";
  switch (e.code) {
    case "KeyJ":
      return "rewind";
    case "KeyK":
      return "pause";
    case "KeyL":
      return "forward";
    case "KeyI":
      return "mark-in";
    case "KeyO":
      return "mark-out";
  }
}
