import {
  arrangeShots,
  orderedSelection,
  selectWithModifiers,
  singleShot,
  type SelectionModifiers,
  type ShotOperation,
  type ShotSelection,
} from "../lib/shotSelection";
import { freeze, produce } from "immer";
import { placeBoard, type BoardSettings } from "../lib/boardPlacement";
import { addImports, lastTakeNumber, type ShotAsset } from "../lib/folderImport";
import { applyTemplateToProject, type EpisodeTemplate } from "../lib/episodeTemplate";
import { stampLocalAsset, stampLocalTake } from "../lib/mediaProvider";
import { applyRename } from "../lib/shotRename";
import { mediaIndex, validMedia } from "../lib/mediaManager";
import { mediaPosition } from "../lib/mediaPosition";
import { reuseSelection } from "../lib/mediaLibrary";
import { validTrim, type SourceTrim } from "../lib/source";
import type { DialogueChange } from "../lib/subtitles";
import { trimPlan, type TrimRequest } from "../lib/trim";
import type { RipplePlan } from "../lib/ripple";
import { splitAt, joinAt } from "../lib/split";
import {
  episodeLength,
  markFrame,
  markedBounds,
  nextRate,
  type Marks,
  type PlayLoop,
} from "../lib/transport";
import { snapshot, sameCut, shotLength } from "../lib/cuts";
import { create } from "zustand";
import { frameUs, nearestFrame, uid } from "../lib/time";
import { shotAt } from "../lib/timeline";
import { setAspect } from "../lib/formats";
import type {
  AssembledShot,
  Asset,
  BgmClip,
  Episode,
  Project,
  ReviewMark,
  Scene,
  Shot,
  Take,
  TakeRating,
  ToolchainStatus,
} from "../types/vedia";

export function blankProject(): Project {
  const now = new Date().toISOString();
  const shot1Id = uid();
  const epId = uid();
  return {
    schema_version: 2,
    id: uid(),
    name: "未命名工程",
    created_at: now,
    updated_at: now,
    settings: {
      width: 1080,
      height: 1920,
      aspect: "9:16",
      fps: "25/1",
      audio_sample_rate: 48000,
    },
    assets: [],
    episodes: [
      {
        id: epId,
        number: 1,
        title: "第 1 集",
        bgm_clips: [],
        scenes: [
          {
            id: uid(),
            number: 1,
            title: "第 1 场",
            shots: [
              {
                id: shot1Id,
                number: 1,
                title: "镜头 1",
                picture_description: "",
                dialogue_text: "",
                picture_takes: [],
                active_picture_id: null,
                voice_takes: [],
                active_voice_id: null,
                subtitle_enabled: true,
                fallback_duration_us: 3_000_000,
              },
            ],
          },
        ],
      },
    ],
    active_episode_id: epId,
  };
}

// Loaded projects and edit snapshots are immutable. A mutable import / test
// fixture can still be assembled repeatedly while it is being constructed.
const assemblies = new WeakMap<Project, AssembledShot[]>();
const mediaIndices = new WeakMap<Asset[], ReadonlyMap<string, Asset>>();

export function indexAssets(assets: Asset[]): ReadonlyMap<string, Asset> {
  const cached = mediaIndices.get(assets);
  if (cached) return cached;
  const index = new Map(assets.map((asset) => [asset.id, asset]));
  if (Object.isFrozen(assets)) mediaIndices.set(assets, index);
  return index;
}

export function assembleEpisode(project: Project): AssembledShot[] {
  const cached = assemblies.get(project);
  if (cached) return cached;
  const ep = project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  if (!ep) return [];
  const assetMap = indexAssets(project.assets);
  const out: AssembledShot[] = [];
  let cursor = 0;

  for (const scene of ep.scenes) {
    for (const shot of scene.shots) {
      const picTake = shot.picture_takes.find((t) => t.id === shot.active_picture_id) ?? null;
      const picAsset = picTake ? (assetMap.get(picTake.asset_id) ?? null) : null;
      const voiceTake = shot.voice_takes.find((t) => t.id === shot.active_voice_id) ?? null;
      const voiceAsset = voiceTake ? (assetMap.get(voiceTake.asset_id) ?? null) : null;

      const duration_us = shotLength(shot, picTake, voiceTake);

      out.push({
        shot_id: shot.id,
        review_marks: shot.review_marks ?? [],
        scene_id: scene.id,
        scene_number: scene.number,
        shot_number: shot.number,
        title: shot.title,
        dialogue_text: shot.dialogue_text,
        subtitle_enabled: shot.subtitle_enabled,
        timeline_start_us: cursor,
        duration_us,
        picture_take: picTake,
        picture_asset: picAsset,
        voice_take: voiceTake,
        voice_asset: voiceAsset,
      });
      cursor += duration_us;
    }
  }
  if (Object.isFrozen(project)) assemblies.set(project, out);
  return out;
}

interface EditSnapshot extends ShotSelection {
  project: Project;
  playheadUs: number;
  marks: Marks;
  label: string;
}

function pushHistory(
  stack: EditSnapshot[],
  { project, selectedShotId, selectedShotIds, selectionAnchorId, playheadUs, marks }: WorkbenchState,
  label: string,
) {
  return [
    ...stack.slice(-39),
    { project, selectedShotId, selectedShotIds, selectionAnchorId, playheadUs, marks, label },
  ];
}

interface NoticeAction {
  label: string;
  run: () => void;
  project: Project;
}

export interface BusyAction {
  cancel: () => void;
  percent?: number;
}

interface WorkbenchState extends ShotSelection {
  project: Project;
  /** Local session only. Reopening a copy can preserve every project and episode ID. */
  documentSerial: number;
  projectPath: string | null;
  // Publish the save point in the same revision as the opened document.
  // Undo/redo compares identity against this snapshot, not the file name.
  savedProject: Project | null;
  playheadUs: number;
  isPlaying: boolean;
  /** Audition a new take with up to one second from each neighbor. */
  contextLoopEnabled: boolean;
  loopRange: PlayLoop | null;
  marks: Marks;
  playbackRate: number;
  setMark: (edge: "in" | "out" | "clear") => void;
  playMarked: () => void;
  shuttle: (direction: 1 | -1) => void;
  toolchain: ToolchainStatus | null;
  toast: {
    type: "info" | "success" | "error";
    text: string;
    undoProject?: Project;
    action?: NoticeAction;
  } | null;
  busyLabel: string | null;
  busyAction?: BusyAction;
  editGroup: { key: string; time: number } | null;
  finishEditing: () => void;
  undoStack: EditSnapshot[];
  redoStack: EditSnapshot[];

  setToolchain: (status: ToolchainStatus) => void;
  showToast: (type: "info" | "success" | "error", text: string, action?: NoticeAction) => void;
  clearToast: () => void;
  setBusy: (label: string | null, action?: BusyAction) => void;
  setPlayheadUs: (us: number) => void;
  setIsPlaying: (playing: boolean) => void;
  trimPicture: (side: "start" | "end") => void;
  applyTrim: (request: TrimRequest) => void;
  toggleContextLoop: () => void;
  loopReview: (id: string, time: number) => void;
  selectShot: (shotId: string, jumpPlayhead?: boolean, modifiers?: SelectionModifiers) => void;
  setSelectedShots: (ids: string[], primary?: string, anchor?: string) => void;
  moveShots: (ids: string[], targetId: string, side: "before" | "after") => void;
  duplicateShots: (ids: string[]) => void;
  deleteShots: (ids: string[]) => void;

  loadProject: (project: Project, path: string | null, restored?: boolean) => void;
  markSaved: (snapshot: Project, path: string | null) => void;
  updateProjectMeta: (patch: { name?: string; aspect?: string; fps?: string }) => void;

  undo: () => void;
  redo: () => void;

  saveCut: (name: string) => string;
  renameCut: (id: string, name: string) => void;
  deleteCut: (id: string) => void;
  restoreCut: (id: string) => void;
  addEpisode: () => void;
  applyEpisodeTemplate: (template: EpisodeTemplate, createEpisode?: boolean) => void;
  renameShotTitles: (changes: { id: string; title: string }[]) => void;
  selectEpisode: (episodeId: string) => void;
  renameSection: (id: string, title: string) => void;
  splitAtPlayhead: () => void;
  joinAtPlayhead: () => void;
  applyRipple: (plan: RipplePlan) => void;
  duplicateShot: (id: string) => void;
  addScene: () => void;
  addShot: (sceneId: string) => void;
  deleteShot: (shotId: string) => void;
  moveShot: (shotId: string, direction: -1 | 1) => void;
  putReview: (shotId: string, mark: ReviewMark) => void;
  deleteReview: (shotId: string, id: string) => void;
  updateShotText: (
    shotId: string,
    patch: {
      title?: string;
      picture_description?: string;
      dialogue_text?: string;
      subtitle_enabled?: boolean;
    },
  ) => void;
  setSubtitleVisibility: (project: Project, ids: string[], enabled: boolean) => boolean;
  replaceDialogue: (episodeId: string, changes: DialogueChange[]) => boolean;
  replaceEpisodeScenes: (scenes: Scene[]) => void;

  attachAssetsToShot: (shotId: string, slot: "picture" | "voice", assets: Asset[]) => void;
  applySourceTrim: (trim: SourceTrim) => void;
  activateTake: (shotId: string, slot: "picture" | "voice", takeId: string) => void;
  updateTake: (
    shotId: string,
    slot: "picture" | "voice",
    takeId: string,
    patch: Partial<
      Pick<Take, "trim_in_us" | "trim_out_us" | "volume" | "muted" | "rating" | "note" | "label">
    >,
  ) => void;
  deleteTake: (shotId: string, slot: "picture" | "voice", takeId: string) => void;

  importShotAssets: (batch: ShotAsset[]) => void;
  placeBoardFrames: (
    project: Project,
    selected: string | null,
    settings: BoardSettings,
    assets: Asset[],
  ) => void;
  reuseAsset: (id: string) => number;
  forgetUnused: (ids: readonly string[]) => number;
  relinkAssets: (replacements: Asset[]) => void;
  relinkAsset: (id: string, replacement: Asset) => void;
  addBgmAssets: (assets: Asset[]) => void;
  updateBgm: (
    bgmId: string,
    patch: Partial<
      Pick<
        BgmClip,
        | "volume"
        | "muted"
        | "timeline_start_us"
        | "trim_in_us"
        | "trim_out_us"
        | "fade_in_us"
        | "fade_out_us"
      >
    >,
  ) => void;
  deleteBgm: (bgmId: string) => void;
}

const initialProject = freeze(blankProject(), true);
const initialShotId = initialProject.episodes[0]?.scenes[0]?.shots[0]?.id ?? null;

function mutateProject(
  state: WorkbenchState,
  label: string,
  mutator: (draft: Project) => void,
  editKey?: string,
): Partial<WorkbenchState> {
  // Copy the modified path only. A text edit in one shot must not duplicate
  // thousands of original files and takes for each entry in undo history.
  const changed = produce(state.project, (draft) => {
    mutator(draft);
  });
  if (changed === state.project) return state;
  const project = Object.freeze({ ...changed, updated_at: new Date().toISOString() });
  // One slider gesture or a burst of typing occupies one history slot.
  const time = performance.now();
  const continued = editKey && state.editGroup?.key === editKey && time - state.editGroup.time < 1500;
  const undoStack = continued ? state.undoStack : pushHistory(state.undoStack, state, label);
  return {
    project,
    ...(state.loopRange?.reviewId || state.loopRange?.marked
      ? { isPlaying: false, playbackRate: 1 }
      : {}),
    editGroup: editKey ? { key: editKey, time } : null,
    loopRange: null,
    undoStack,
    redoStack: [],
  };
}

function findShot(project: Project, shotId: string): Shot | null {
  for (const scene of getActiveEp(project)?.scenes ?? []) {
    const found = scene.shots.find((shot) => shot.id === shotId);
    if (found) return found;
  }
  return null;
}

function getActiveEp(project: Project): Episode | null {
  return (
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0] ?? null
  );
}

function restoreSelection(
  project: Project,
  selected: string | null,
  position?: Pick<EditSnapshot, "playheadUs" | "marks"> & Partial<ShotSelection>,
) {
  const shots = assembleEpisode(project);
  const shot = shots.find((s) => s.shot_id === selected) ?? shots[0];
  return {
    project,
    editGroup: null,
    ...(position?.selectedShotIds?.length && shot
      ? orderedSelection(shots, position.selectedShotIds, shot.shot_id, position.selectionAnchorId)
      : singleShot(shot?.shot_id ?? null)),
    playheadUs: position
      ? Math.min(position.playheadUs, episodeLength(shots))
      : (shot?.timeline_start_us ?? 0),
    playbackRate: 1,
    marks: position?.marks ?? {},
    isPlaying: false,
    loopRange: null,
  };
}

// Take edits keep the same ordered shot IDs and therefore the exact
// selection, including its anchor. Explicit audition can then override
// the cursor and start its own loop without losing the marked range.
function retainMediaPosition(state: WorkbenchState, next: Partial<WorkbenchState>) {
  if (next.project === state.project || !next.project) return next;
  return {
    ...next,
    ...mediaPosition(
      assembleEpisode(state.project),
      assembleEpisode(next.project),
      state.playheadUs,
      state.marks,
      state.project.settings.fps,
    ),
    isPlaying: false,
    playbackRate: 1,
    loopRange: null,
  };
}

function previewTake(project: Project, shotId: string, loop: boolean) {
  const shots = assembleEpisode(project);
  const index = shots.findIndex((s) => s.shot_id === shotId);
  const shot = shots[index];
  if (!shot) return null;
  const startUs = shot.timeline_start_us - Math.min(1e6, shots[index - 1]?.duration_us ?? 0);
  const endUs =
    shot.timeline_start_us + shot.duration_us + Math.min(1e6, shots[index + 1]?.duration_us ?? 0);
  return {
    ...singleShot(shotId),
    playheadUs: loop ? startUs : shot.timeline_start_us,
    isPlaying: loop,
    playbackRate: 1,
    loopRange: loop ? { startUs, endUs } : null,
  };
}

function takeEditLabel(patch: Partial<Take>) {
  if (patch.rating !== undefined) return "标记版本";
  if (patch.volume !== undefined) return "调整音量";
  if (patch.muted !== undefined) return "切换静音";
  if (patch.note !== undefined) return "编辑版本备注";
  if (patch.label !== undefined) return "重命名版本";
  return "裁剪素材";
}

function editShots(state: WorkbenchState, ids: string[], op: ShotOperation, followOffset = true) {
  const episode = getActiveEp(state.project);
  if (!episode || state.busyLabel) return state;
  const result = arrangeShots(episode.scenes, ids, op);
  if (!result) return state;
  const verb = { move: "移动", duplicate: "复制", delete: "删除" }[op.kind];
  const next = mutateProject(
    state,
    verb + (ids.length === 1 ? "镜头" : " " + ids.length + " 个镜头"),
    (p) => {
      getActiveEp(p)!.scenes = result.scenes;
    },
  );
  const project = next.project!;
  const before = assembleEpisode(state.project);
  const after = assembleEpisode(project);
  const primary = state.selectedShotId;
  if (op.kind === "delete") {
    const removed = new Set(ids);
    const focus = primary ? before.findIndex((s) => s.shot_id === primary) : 0;
    const remainingBefore = before.slice(0, focus).filter((s) => !removed.has(s.shot_id)).length;
    const target = after[Math.min(remainingBefore, after.length - 1)];
    return { ...next, ...restoreSelection(project, target?.shot_id ?? null) };
  }
  const sourceId = primary && ids.includes(primary) ? primary : ids[0];
  const from = before.find((s) => s.shot_id === sourceId)!;
  const selection =
    op.kind === "duplicate"
      ? orderedSelection(after, [...result.copies.values()], result.copies.get(sourceId))
      : orderedSelection(after, ids, sourceId, state.selectionAnchorId);
  const to = after.find((s) => s.shot_id === selection.selectedShotId)!;
  const offset = state.playheadUs - from.timeline_start_us;
  const keepOffset = followOffset && op.kind === "move" && offset >= 0 && offset < from.duration_us;
  return {
    ...next,
    ...restoreSelection(project, to.shot_id, {
      ...selection,
      playheadUs: to.timeline_start_us + (keepOffset ? offset : 0),
      marks: op.kind === "move" ? state.marks : {},
    }),
  };
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  project: initialProject,
  documentSerial: 0,
  editGroup: null,
  finishEditing: () => set((s) => (s.editGroup ? { editGroup: null } : s)),
  projectPath: null,
  savedProject: initialProject,
  ...singleShot(initialShotId),
  playheadUs: 0,
  isPlaying: false,
  contextLoopEnabled: true,
  playbackRate: 1,
  marks: {},
  loopRange: null,
  toolchain: null,
  toast: null,
  busyLabel: null,
  undoStack: [],
  redoStack: [],

  setToolchain: (toolchain) => set({ toolchain }),
  showToast: (type, text, action) => set({ toast: { type, text, action } }),
  clearToast: () => set({ toast: null }),
  setBusy: (busyLabel, busyAction) => set({ busyLabel, busyAction }),
  setPlayheadUs: (playheadUs) => set({ playheadUs: Math.max(0, playheadUs) }),
  trimPicture: (side) =>
    set((state) => {
      const { project, playheadUs, loopRange } = state;
      if (state.busyLabel || !Number.isFinite(playheadUs)) return state;
      const shots = assembleEpisode(project);
      const shot = shots[shotAt(shots, playheadUs)];
      if (!shot) return state;
      const stopped = { isPlaying: false, playbackRate: 1, loopRange: null };
      // Context playback includes one second of each neighbour. Never cut
      // that neighbour while the editor is auditioning a different shot.
      if (
        loopRange &&
        !loopRange.marked &&
        !loopRange.reviewId &&
        state.selectedShotId !== shot.shot_id
      )
        return {
          ...stopped,
          toast: { type: "info", text: "播放头在相邻镜头，请先定位要裁剪的镜头。" },
        };
      const { picture_take: take, picture_asset: asset, timeline_start_us: start, duration_us } = shot;
      if (
        !take ||
        !asset ||
        asset.kind === "audio" ||
        playheadUs < start ||
        playheadUs >= start + duration_us ||
        !validTrim(take.trim_in_us, take.trim_out_us, asset.duration_us)
      )
        return state;
      // Both commands keep the current frame. Round the two project-clock
      // positions independently to avoid a one-microsecond drift at 29.97.
      const frame = frameUs(project.settings.fps);
      const index = nearestFrame(playheadUs, frame);
      // Existing cuts can sit between ticks. The first and last visible
      // frames must not shave a fractional frame off untouched boundaries.
      const tail = start + duration_us;
      const at = index <= nearestFrame(start, frame) ? start : Math.round(index * frame);
      const end = index + 1 >= nearestFrame(tail, frame) ? tail : Math.round((index + 1) * frame);
      const from = side === "start" ? take.trim_in_us + (at - start) : take.trim_in_us;
      const to = side === "end" ? take.trim_in_us + (end - start) : take.trim_out_us;
      if (from === take.trim_in_us && to === take.trim_out_us)
        return state.isPlaying || loopRange ? stopped : state;
      if (!validTrim(from, to, asset.duration_us))
        return { ...stopped, toast: { type: "info", text: "请至少保留 0.1 秒画面" } };
      // Commit the new bounds, playback state and selection together so
      // the decoder never seeks a new playhead against the old source in.
      const next = mutateProject(state, "裁剪素材", (p) => {
        const source = findShot(p, shot.shot_id)!;
        const target = source.picture_takes.find((t) => t.id === take.id)!;
        target.trim_in_us = from;
        target.trim_out_us = to;
      });
      return {
        ...next,
        ...restoreSelection(next.project!, shot.shot_id, {
          playheadUs: side === "start" ? start : at,
          marks: state.marks,
        }),
      };
    }),
  applyTrim: (request) =>
    set((state) => {
      if (state.busyLabel || !request.frames) return state;
      if (request.project !== state.project)
        return { toast: { type: "info", text: "工程已变化，请重新确认修剪" } };
      const plan = trimPlan(assembleEpisode(state.project), request);
      if ("error" in plan) return { toast: { type: "info", text: plan.error! } };
      const { a, b, delta, at, roll } = plan;
      const next = mutateProject(state, roll ? "滚动修剪" : "滑移画面", (draft) => {
        const take = (item: typeof a) =>
          findShot(draft, item.shot.shot_id)!.picture_takes.find((t) => t.id === item.take.id)!;
        take(a).trim_out_us += delta;
        take(b).trim_in_us += delta;
      });
      return {
        ...next,
        ...restoreSelection(next.project!, b.shot.shot_id, {
          playheadUs: roll ? at : request.time,
          marks: state.marks,
        }),
        toast: {
          type: "success",
          text:
            (roll ? "已移动切点" : "已滑移画面") +
            (request.frames > 0 ? " +" : " ") +
            request.frames +
            " 帧",
        },
      };
    }),
  setIsPlaying: (isPlaying) => set({ isPlaying, loopRange: null, playbackRate: 1 }),
  shuttle: (direction) =>
    set((s) => {
      const total = episodeLength(assembleEpisode(s.project));
      if (!total) return s;
      const playbackRate = nextRate(s.isPlaying ? s.playbackRate : 0, direction);
      const playheadUs =
        direction > 0 && s.playheadUs >= total
          ? 0
          : direction < 0 && s.playheadUs === 0
            ? total
            : s.playheadUs;
      return { playheadUs, playbackRate, isPlaying: true, loopRange: null };
    }),
  setMark: (edge) =>
    set((s) => {
      const marks =
        edge === "clear"
          ? {}
          : markFrame(
              s.marks,
              edge,
              s.playheadUs,
              episodeLength(assembleEpisode(s.project)),
              s.project.settings.fps,
            );
      return {
        marks,
        ...(s.loopRange?.marked ? { isPlaying: false, loopRange: null, playbackRate: 1 } : {}),
      };
    }),
  playMarked: () =>
    set((s) => {
      if (s.loopRange?.marked) return { isPlaying: false, loopRange: null, playbackRate: 1 };
      const range = markedBounds(s.marks, episodeLength(assembleEpisode(s.project)));
      if (!range) return { toast: { type: "info", text: "先按 I 或 O 设置标记" } };
      return {
        isPlaying: true,
        playbackRate: 1,
        playheadUs: range.startUs,
        loopRange: { ...range, marked: true },
      };
    }),
  loopReview: (reviewId, time) =>
    set((state) => {
      const total = assembleEpisode(state.project).reduce((sum, s) => sum + s.duration_us, 0);
      const startUs = Math.max(0, time - 1e6);
      const endUs = Math.min(total, time + 1e6);
      return {
        isPlaying: true,
        playbackRate: 1,
        playheadUs: startUs,
        loopRange: { startUs, endUs, reviewId },
      };
    }),
  toggleContextLoop: () =>
    set((s) => ({
      contextLoopEnabled: !s.contextLoopEnabled,
      loopRange: s.loopRange?.reviewId || s.loopRange?.marked ? s.loopRange : null,
    })),

  selectShot: (shotId, jumpPlayhead = true, modifiers = {}) =>
    set((state) => {
      const shots = assembleEpisode(state.project);
      const selected = selectWithModifiers(shots, state, shotId, modifiers);
      if (!selected) return state;
      const target = jumpPlayhead && shots.find((s) => s.shot_id === selected.selectedShotId);
      return {
        ...selected,
        editGroup: null,
        loopRange: null,
        ...(target ? { playheadUs: target.timeline_start_us } : {}),
      };
    }),

  setSelectedShots: (ids, primary, anchor) =>
    set((state) => {
      const selected = orderedSelection(
        assembleEpisode(state.project),
        ids,
        primary ?? state.selectedShotId,
        anchor,
      );
      return selected.selectedShotId ? { ...selected, editGroup: null, loopRange: null } : state;
    }),

  loadProject: (project, path, restored = false) => {
    set({
      ...restoreSelection(freeze(project, true), null),
      documentSerial: get().documentSerial + 1,
      projectPath: path,
      savedProject: restored ? null : project,
      toast: null,
      undoStack: [],
      redoStack: [],
    });
  },

  markSaved: (snapshot, projectPath) =>
    set((state) =>
      state.project === snapshot ? { savedProject: snapshot, projectPath, editGroup: null } : state,
    ),

  updateProjectMeta: (patch) =>
    set((state) =>
      mutateProject(
        state,
        patch.name !== undefined ? "重命名工程" : patch.fps !== undefined ? "调整帧率" : "调整画幅",
        (p) => {
          if (patch.name !== undefined) p.name = patch.name;
          if (patch.fps !== undefined) p.settings.fps = patch.fps;
          if (patch.aspect !== undefined) setAspect(p.settings, patch.aspect);
        },
        patch.name !== undefined ? "name" : undefined,
      ),
    ),

  undo: () =>
    set((state) => {
      if (state.undoStack.length === 0) return state;
      const previous = state.undoStack[state.undoStack.length - 1];
      return {
        ...restoreSelection(previous.project, previous.selectedShotId, previous),
        undoStack: state.undoStack.slice(0, -1),
        redoStack: pushHistory(state.redoStack, state, previous.label),
      };
    }),

  redo: () =>
    set((state) => {
      if (state.redoStack.length === 0) return state;
      const next = state.redoStack[state.redoStack.length - 1];
      return {
        ...restoreSelection(next.project, next.selectedShotId, next),
        redoStack: state.redoStack.slice(0, -1),
        undoStack: pushHistory(state.undoStack, state, next.label),
      };
    }),

  saveCut: (name) => {
    const current = getActiveEp(get().project);
    if (!current || !name.trim()) return "";
    const cut = snapshot(current, name.trim());
    set((s) =>
      mutateProject(s, "保存剪辑方案", (p) => {
        const ep = getActiveEp(p)!;
        ep.cuts = [cut, ...(ep.cuts ?? [])];
      }),
    );
    return cut.id;
  },

  renameCut: (id, name) =>
    set((s) =>
      mutateProject(s, "重命名剪辑方案", (p) => {
        const ep = getActiveEp(p)!;
        ep.cuts = ep.cuts?.map((c) => (c.id === id ? { ...c, name: name.trim() || c.name } : c));
      }),
    ),

  deleteCut: (id) =>
    set((s) =>
      mutateProject(s, "删除剪辑方案", (p) => {
        const ep = getActiveEp(p)!;
        ep.cuts = ep.cuts?.filter((c) => c.id !== id);
      }),
    ),

  restoreCut: (id) =>
    set((state) => {
      const current = getActiveEp(state.project);
      const cut = current?.cuts?.find((c) => c.id === id);
      if (!current || !cut || sameCut(current, cut)) return state;
      const saved = current.cuts?.find((c) => sameCut(current, c));
      const next = mutateProject(state, "恢复剪辑方案", (p) => {
        const ep = getActiveEp(p)!;
        if (!saved) {
          const safety = snapshot(current, "恢复前 · " + new Date().toLocaleString());
          ep.cuts = [safety, ...(ep.cuts ?? [])];
        }
        ep.scenes = structuredClone(cut.scenes);
        ep.bgm_clips = structuredClone(cut.bgm_clips);
      });
      return { ...next, ...restoreSelection(next.project!, state.selectedShotId) };
    }),

  addEpisode: () =>
    set((state) => {
      const epId = uid();
      const shotId = uid();
      const next = mutateProject(state, "新建分集", (p) => {
        const num = p.episodes.length + 1;
        p.episodes.push({
          id: epId,
          number: num,
          title: `第 ${num} 集`,
          bgm_clips: [],
          scenes: [
            {
              id: uid(),
              number: 1,
              title: "第 1 场",
              shots: [
                {
                  id: shotId,
                  number: 1,
                  title: "镜头 1",
                  picture_description: "",
                  dialogue_text: "",
                  picture_takes: [],
                  active_picture_id: null,
                  voice_takes: [],
                  active_voice_id: null,
                  subtitle_enabled: true,
                  fallback_duration_us: 3_000_000,
                },
              ],
            },
          ],
        });
        p.active_episode_id = epId;
      });
      return { ...next, ...restoreSelection(next.project!, shotId) };
    }),

  applyEpisodeTemplate: (template, createEpisode = false) =>
    set((state) => {
      const epId = uid();
      const shotId = uid();
      const next = mutateProject(state, createEpisode ? "新建分集并应用模板" : "应用剧集模板", (p) => {
        if (createEpisode) {
          const num = p.episodes.length + 1;
          p.episodes.push({
            id: epId,
            number: num,
            title: `第 ${num} 集`,
            bgm_clips: [],
            scenes: [
              {
                id: uid(),
                number: 1,
                title: "第 1 场",
                shots: [
                  {
                    id: shotId,
                    number: 1,
                    title: "镜头 1",
                    picture_description: "",
                    dialogue_text: "",
                    picture_takes: [],
                    active_picture_id: null,
                    voice_takes: [],
                    active_voice_id: null,
                    subtitle_enabled: template.production.subtitle_default !== false,
                    fallback_duration_us: 3_000_000,
                  },
                ],
              },
            ],
          });
          p.active_episode_id = epId;
        }
        applyTemplateToProject(p, template);
      });
      return createEpisode ? { ...next, ...restoreSelection(next.project!, shotId) } : next;
    }),

  renameShotTitles: (changes) =>
    set((state) => {
      if (!changes.length) return state;
      return mutateProject(state, "批量整理镜号", (p) => {
        const episode = getActiveEp(p);
        if (episode) applyRename(episode, changes);
      });
    }),

  selectEpisode: (episodeId) =>
    set((state) => {
      if (state.project.active_episode_id === episodeId) return state;
      const ep = state.project.episodes.find((e) => e.id === episodeId);
      if (!ep) return state;
      const firstShot = ep.scenes.flatMap((sc) => sc.shots)[0]?.id ?? null;
      return {
        editGroup: null,
        project: Object.freeze({ ...state.project, active_episode_id: episodeId }),
        ...singleShot(firstShot),
        playheadUs: 0,
        playbackRate: 1,
        marks: {},
        isPlaying: false,
        loopRange: null,
      };
    }),

  renameSection: (id, title) =>
    set((state) => {
      const ep = getActiveEp(state.project);
      const section = ep?.id === id ? ep : ep?.scenes.find((sc) => sc.id === id);
      const name = title.trim();
      if (!section || !name || name === section.title) return state;
      return mutateProject(state, ep?.id === id ? "重命名分集" : "重命名场次", (p) => {
        const active = getActiveEp(p)!;
        const target = active.id === id ? active : active.scenes.find((sc) => sc.id === id)!;
        target.title = name;
      });
    }),

  splitAtPlayhead: () =>
    set((state) => {
      if (state.busyLabel) return state;
      const { project, playheadUs, marks } = state;
      const cut = splitAt(project, assembleEpisode(project), playheadUs);
      if ("error" in cut) return { toast: { type: "info", text: cut.error } };
      const next = mutateProject(state, "分割镜头", (p) => {
        const scene = getActiveEp(p)!.scenes.find((sc) => sc.id === cut.sceneId)!;
        scene.shots.splice(cut.index, 1, cut.left, cut.right);
        scene.shots.forEach((s, index) => {
          s.number = index + 1;
        });
      });
      return {
        ...next,
        ...restoreSelection(next.project!, cut.right.id, { playheadUs: cut.time, marks }),
        toast: null,
      };
    }),

  joinAtPlayhead: () =>
    set((state) => {
      if (state.busyLabel) return state;
      const { project, playheadUs, marks } = state;
      const join = joinAt(project, assembleEpisode(project), playheadUs);
      if ("error" in join) return { toast: { type: "info", text: join.error } };
      const next = mutateProject(state, "合并镜头", (p) => {
        const scene = getActiveEp(p)!.scenes.find((sc) => sc.id === join.sceneId)!;
        scene.shots.splice(join.index, 2, join.shot);
        scene.shots.forEach((s, index) => {
          s.number = index + 1;
        });
      });
      return {
        ...next,
        ...restoreSelection(next.project!, join.shot.id, { playheadUs: join.time, marks }),
        toast: null,
      };
    }),

  applyRipple: (plan) =>
    set((state) => {
      if (state.busyLabel) return state;
      if (state.project !== plan.project || state.marks !== plan.marks)
        return { toast: { type: "info", text: "工程或标记已变化，请重新确认删除区间" } };
      const next = mutateProject(state, "波纹删除", (p) => {
        const ep = getActiveEp(p)!;
        if (!plan.existing) ep.cuts = [plan.safety, ...(ep.cuts ?? [])];
        ep.scenes = plan.scenes;
      });
      return {
        ...next,
        ...restoreSelection(next.project!, plan.selectedShotId, {
          playheadUs: plan.startUs,
          marks: {},
        }),
        toast: { type: "success", text: "已删除区间，原剪辑保留在「" + plan.safety.name + "」" },
      };
    }),

  duplicateShot: (id) => get().duplicateShots([id]),
  duplicateShots: (ids) => set((state) => editShots(state, ids, { kind: "duplicate" })),

  addScene: () =>
    set((state) => {
      const shotId = uid();
      const next = mutateProject(state, "新建场次", (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        const num = ep.scenes.length + 1;
        ep.scenes.push({
          id: uid(),
          number: num,
          title: `第 ${num} 场`,
          shots: [
            {
              id: shotId,
              number: 1,
              title: "镜头 1",
              picture_description: "",
              dialogue_text: "",
              picture_takes: [],
              active_picture_id: null,
              voice_takes: [],
              active_voice_id: null,
              subtitle_enabled: true,
              fallback_duration_us: 3_000_000,
            },
          ],
        });
      });
      return { ...next, ...restoreSelection(next.project!, shotId) };
    }),

  addShot: (sceneId) =>
    set((state) => {
      const shotId = uid();
      const next = mutateProject(state, "添加镜头", (p) => {
        const ep = getActiveEp(p);
        const scene = ep?.scenes.find((s) => s.id === sceneId);
        if (!scene) return;
        const num = scene.shots.length + 1;
        scene.shots.push({
          id: shotId,
          number: num,
          title: `镜头 ${num}`,
          picture_description: "",
          dialogue_text: "",
          picture_takes: [],
          active_picture_id: null,
          voice_takes: [],
          active_voice_id: null,
          subtitle_enabled: true,
          fallback_duration_us: 3_000_000,
        });
      });
      return { ...next, ...restoreSelection(next.project!, shotId) };
    }),

  deleteShot: (id) => get().deleteShots([id]),
  deleteShots: (ids) => set((state) => editShots(state, ids, { kind: "delete" })),
  // A step from the shot list cues its first frame. Dragging a group on
  // the timeline instead keeps the playhead relative to the primary shot.
  moveShot: (id, direction) =>
    set((state) => {
      const scene = getActiveEp(state.project)?.scenes.find((s) =>
        s.shots.some((shot) => shot.id === id),
      );
      if (!scene) return state;
      const neighbor = scene.shots[scene.shots.findIndex((s) => s.id === id) + direction];
      return neighbor
        ? editShots(
            state,
            [id],
            { kind: "move", target: neighbor.id, side: direction < 0 ? "before" : "after" },
            false,
          )
        : state;
    }),
  moveShots: (ids, target, side) =>
    set((state) => editShots(state, ids, { kind: "move", target, side })),

  putReview: (shotId, mark) =>
    set((state) =>
      mutateProject(state, "编辑批注", (p) => {
        const shot = findShot(p, shotId);
        if (!shot) return;
        const marks = (shot.review_marks ??= []);
        const index = marks.findIndex((m) => m.id === mark.id);
        if (index < 0) marks.push(mark);
        else marks[index] = mark;
      }),
    ),

  deleteReview: (shotId, id) =>
    set((state) =>
      mutateProject(state, "删除批注", (p) => {
        const shot = findShot(p, shotId);
        if (shot) shot.review_marks = shot.review_marks?.filter((m) => m.id !== id);
      }),
    ),

  updateShotText: (shotId, patch) =>
    set((state) =>
      mutateProject(
        state,
        patch.title !== undefined
          ? "修改镜头标题"
          : patch.subtitle_enabled !== undefined
            ? "切换字幕"
            : patch.picture_description !== undefined
              ? "修改画面描述"
              : "修改台词",
        (p) => {
          const shot = findShot(p, shotId);
          if (!shot) return;
          if (patch.title !== undefined) shot.title = patch.title;
          if (patch.picture_description !== undefined)
            shot.picture_description = patch.picture_description;
          if (patch.dialogue_text !== undefined) shot.dialogue_text = patch.dialogue_text;
          if (patch.subtitle_enabled !== undefined) shot.subtitle_enabled = patch.subtitle_enabled;
        },
        patch.subtitle_enabled === undefined ? shotId + Object.keys(patch).join() : undefined,
      ),
    ),

  setSubtitleVisibility: (project, ids, enabled) => {
    if (!ids.length || get().project !== project || get().busyLabel) return false;
    const ep = getActiveEp(project);
    if (!ep) return false;
    const targets = new Set(ids);
    if (targets.size !== ids.length) return false;
    let matches = 0;
    let changed = false;
    for (const scene of ep.scenes) {
      for (const shot of scene.shots) {
        if (!targets.has(shot.id)) continue;
        matches++;
        if (shot.subtitle_enabled !== enabled) changed = true;
      }
    }
    if (!changed || matches !== targets.size) return false;
    set((state) =>
      mutateProject(state, enabled ? "批量开启字幕" : "批量关闭字幕", (p) => {
        for (const scene of getActiveEp(p)!.scenes)
          for (const shot of scene.shots) if (targets.has(shot.id)) shot.subtitle_enabled = enabled;
      }),
    );
    return true;
  },

  replaceDialogue: (episodeId, changes) => {
    const ep = getActiveEp(get().project);
    if (!ep || ep.id !== episodeId || !changes.length) return false;
    const edits = new Map(changes.map((c) => [c.id, c]));
    if (edits.size !== changes.length) return false;
    // Reject the entire stale preview before opening an undo transaction.
    const seen = new Set<string>();
    for (const scene of ep.scenes) {
      for (const shot of scene.shots) {
        const edit = edits.get(shot.id);
        if (!edit) continue;
        if (seen.has(shot.id) || shot.dialogue_text !== edit.before) return false;
        seen.add(shot.id);
      }
    }
    if (seen.size !== edits.size || changes.every((c) => c.before === c.after)) return false;
    set((state) =>
      mutateProject(state, "批量修改台词", (p) => {
        for (const scene of getActiveEp(p)!.scenes) {
          for (const shot of scene.shots) {
            const edit = edits.get(shot.id);
            if (edit) shot.dialogue_text = edit.after;
          }
        }
      }),
    );
    return true;
  },

  replaceEpisodeScenes: (scenes) =>
    set((state) => {
      const next = mutateProject(state, "导入分镜", (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.scenes = scenes;
      });
      const firstShot = scenes[0]?.shots[0]?.id ?? null;
      return { ...next, ...restoreSelection(next.project!, firstShot) };
    }),

  attachAssetsToShot: (shotId, slot, assets) =>
    set((state) =>
      retainMediaPosition(
        state,
        mutateProject(state, slot === "picture" ? "导入画面" : "导入配音", (p) => {
          const shot = findShot(p, shotId);
          if (!shot || !assets.length) return;
          const list = slot === "picture" ? shot.picture_takes : shot.voice_takes;
          let version = lastTakeNumber(list);
          // The previous revision has a cached media index. Only track new
          // IDs for this gesture, even with thousands of existing originals.
          const existing = indexAssets(state.project.assets);
          const incoming = new Map<string, Asset>();
          const created_at = new Date().toISOString();
          const batch: Take[] = [];
          for (const candidate of assets) {
            let asset = existing.get(candidate.id) ?? incoming.get(candidate.id);
            if (!asset) {
              asset = stampLocalAsset(candidate);
              incoming.set(asset.id, asset);
            }
            batch.push(
              stampLocalTake(
                {
                  id: uid(),
                  asset_id: asset.id,
                  label: "v" + ++version,
                  trim_in_us: 0,
                  trim_out_us: asset.duration_us,
                  volume: 1.0,
                  rating: "normal",
                  note: "",
                  created_at,
                },
                asset,
              ),
            );
          }
          for (const asset of incoming.values()) p.assets.push(asset);
          const last = batch[batch.length - 1].id;
          if (slot === "picture") {
            shot.picture_takes = list.concat(batch);
            shot.active_picture_id = last;
          } else {
            shot.voice_takes = list.concat(batch);
            shot.active_voice_id = last;
          }
        }),
      ),
    ),

  activateTake: (shotId, slot, takeId) =>
    set((state) => {
      const current = findShot(state.project, shotId);
      const takes = slot === "picture" ? current?.picture_takes : current?.voice_takes;
      if (!current || !takes?.some((take) => take.id === takeId)) return state;
      const same =
        (slot === "picture" ? current.active_picture_id : current.active_voice_id) === takeId;
      const next = same
        ? { project: state.project }
        : mutateProject(state, slot === "picture" ? "选用画面" : "选用配音", (p) => {
            const shot = findShot(p, shotId);
            if (!shot) return;
            if (slot === "picture") {
              shot.active_picture_id = takeId;
            } else {
              shot.active_voice_id = takeId;
            }
          });
      const preview = previewTake(next.project!, shotId, state.contextLoopEnabled);
      return preview ? { ...retainMediaPosition(state, next), ...preview } : state;
    }),

  applySourceTrim: ({ project, shotId, takeId, slot, trim_in_us, trim_out_us, choose }) =>
    set((state) => {
      if (state.busyLabel) return state;
      if (state.project !== project || state.selectedShotId !== shotId)
        return { toast: { type: "info", text: "工程或镜头已变化，请重新打开源监视器" } };
      const source = findShot(project, shotId);
      if (!source) return state;
      const take = (slot === "picture" ? source.picture_takes : source.voice_takes).find(
        (t) => t.id === takeId,
      );
      const asset = take && project.assets.find((a) => a.id === take.asset_id);
      if (!take || !asset || !validTrim(trim_in_us, trim_out_us, asset.duration_us))
        return { toast: { type: "info", text: "请在素材范围内至少保留 0.1 秒" } };
      const current =
        (slot === "picture" ? source.active_picture_id : source.active_voice_id) === takeId;
      if (take.trim_in_us === trim_in_us && take.trim_out_us === trim_out_us && (!choose || current))
        return state;
      const next = mutateProject(state, choose ? "裁剪并选用" : "裁剪素材", (p) => {
        const shot = findShot(p, shotId)!;
        const target = (slot === "picture" ? shot.picture_takes : shot.voice_takes).find(
          (t) => t.id === takeId,
        )!;
        target.trim_in_us = trim_in_us;
        target.trim_out_us = trim_out_us;
        if (choose) {
          if (slot === "picture") shot.active_picture_id = takeId;
          else shot.active_voice_id = takeId;
        }
      });
      if (choose) {
        const preview = previewTake(next.project!, shotId, state.contextLoopEnabled);
        return preview ? { ...retainMediaPosition(state, next), ...preview } : state;
      }
      // Editing an unused candidate leaves program selection and time intact.
      return current ? retainMediaPosition(state, next) : next;
    }),

  updateTake: (shotId, slot, takeId, patch) =>
    set((state) =>
      mutateProject(
        state,
        takeEditLabel(patch),
        (p) => {
          const shot = findShot(p, shotId);
          if (!shot) return;
          const list = slot === "picture" ? shot.picture_takes : shot.voice_takes;
          const take = list.find((t) => t.id === takeId);
          if (!take) return;
          Object.assign(take, patch);
        },
        patch.volume !== undefined || patch.note !== undefined || patch.label !== undefined
          ? takeId + Object.keys(patch).join()
          : undefined,
      ),
    ),

  deleteTake: (shotId, slot, takeId) =>
    set((state) =>
      retainMediaPosition(
        state,
        mutateProject(state, slot === "picture" ? "移除画面" : "移除配音", (p) => {
          const shot = findShot(p, shotId);
          if (!shot) return;
          if (slot === "picture") {
            shot.picture_takes = shot.picture_takes.filter((t) => t.id !== takeId);
            if (shot.active_picture_id === takeId) {
              shot.active_picture_id = shot.picture_takes[0]?.id ?? null;
            }
          } else {
            shot.voice_takes = shot.voice_takes.filter((t) => t.id !== takeId);
            if (shot.active_voice_id === takeId) {
              shot.active_voice_id = shot.voice_takes[0]?.id ?? null;
            }
          }
        }),
      ),
    ),

  importShotAssets: (batch) =>
    set((state) => {
      if (!batch.length) return state;
      const next = mutateProject(state, "批量导入素材", (p) => addImports(p, batch));
      return retainMediaPosition(state, next);
    }),

  placeBoardFrames: (project, selected, settings, assets) =>
    set((state) => {
      if (state.project !== project || state.selectedShotId !== selected)
        throw Error("目标镜头已更改，未加入分镜。");
      let first: string | null = null;
      const next = mutateProject(state, "拆分分镜图", (p) => {
        first = placeBoard(p, selected, settings, assets);
      });
      return settings.destination === "scene"
        ? { ...next, ...restoreSelection(next.project!, first) }
        : retainMediaPosition(state, next);
    }),

  reuseAsset: (id) => {
    const state = get();
    const asset = indexAssets(state.project.assets).get(id);
    if (!asset || state.busyLabel || !validMedia(asset) || asset.source_path.startsWith("offline://"))
      return 0;
    const { jobs } = reuseSelection(state.project, state.selectedShotIds, asset);
    if (!jobs.length) return 0;
    const next = mutateProject(state, "复用素材", (p) => addImports(p, jobs));
    set(retainMediaPosition(state, next));
    return jobs.length;
  },

  forgetUnused: (ids) => {
    if (!ids.length) return 0;
    const state = get();
    if (state.busyLabel) return 0;
    const used = mediaIndex(state.project);
    const remove = new Set(ids);
    const kept = state.project.assets.filter((a) => used.has(a.id) || !remove.has(a.id));
    const count = state.project.assets.length - kept.length;
    // Never touch the filesystem. The media registry tracks both history stacks.
    if (count)
      set(
        mutateProject(state, "移除未引用素材", (p) => {
          p.assets = kept;
        }),
      );
    return count;
  },

  relinkAssets: (replacements) =>
    set((state) => {
      const byId = new Map(replacements.map((a) => [a.id, a]));
      if (!state.project.assets.some((a) => byId.has(a.id))) return state;
      return mutateProject(state, "批量重连素材", (p) => {
        p.assets = p.assets.map((a) => byId.get(a.id) ?? a);
      });
    }),

  relinkAsset: (id, replacement) =>
    set((state) =>
      mutateProject(state, "重新指定素材", (p) => {
        const index = p.assets.findIndex((a) => a.id === id);
        if (index >= 0) p.assets[index] = { ...replacement, id };
      }),
    ),

  addBgmAssets: (assets) =>
    set((state) =>
      mutateProject(state, "添加配乐", (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        for (const asset of assets) {
          if (!p.assets.some((a) => a.id === asset.id)) {
            p.assets.push(stampLocalAsset(asset));
          }
          ep.bgm_clips.push({
            id: uid(),
            asset_id: asset.id,
            label: asset.file_name,
            timeline_start_us: 0,
            trim_in_us: 0,
            trim_out_us: asset.duration_us,
            volume: 0.25,
            muted: false,
          });
        }
      }),
    ),

  updateBgm: (bgmId, patch) =>
    set((state) =>
      mutateProject(
        state,
        patch.muted !== undefined
          ? "切换配乐静音"
          : patch.volume !== undefined
            ? "调整配乐音量"
            : "调整配乐位置与裁剪",
        (p) => {
          const ep = getActiveEp(p);
          const bgm = ep?.bgm_clips.find((b) => b.id === bgmId);
          if (!bgm) return;
          Object.assign(bgm, patch);
        },
        patch.volume !== undefined ? bgmId + "volume" : undefined,
      ),
    ),

  deleteBgm: (bgmId) =>
    set((state) =>
      mutateProject(state, "移除配乐", (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.bgm_clips = ep.bgm_clips.filter((b) => b.id !== bgmId);
      }),
    ),
}));
