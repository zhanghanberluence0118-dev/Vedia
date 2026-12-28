import { snapshot, sameCut, shotLength } from "../lib/cuts";
import { readUiMemory, writeUiMemory } from "../lib/workspace";
import { normalizeSubtitleStyle } from "../lib/subtitles";
import { clampTransition, CUT_TRANSITION, placeOnTimeline } from "../lib/transitions";
import { defaultAudioMix, normalizeAudioMix, normalizeProjectMix } from "../lib/audioMix";
import { create } from "zustand";
import { uid } from "../lib/time";
import type {
  AssembledShot,
  Asset,
  AudioMix,
  BgmClip,
  Episode,
  Project,
  ReviewMark,
  Scene,
  Shot,
  ShotTransition,
  SubtitleStyle,
  Take,
  TakeRating,
  ToolchainStatus,
} from "../types/vedia";

function createInitialProject(): Project {
  const now = new Date().toISOString();
  const shot1Id = uid();
  const shot2Id = uid();
  const shot3Id = uid();
  const epId = uid();
  return {
    schema_version: 2,
    id: uid(),
    name: "未命名 AI 短剧",
    created_at: now,
    updated_at: now,
    settings: {
      width: 1080,
      height: 1920,
      aspect: "9:16",
      fps: "25/1",
      audio_sample_rate: 48000,
      audio_fade_ms: 20,
      subtitle_style: normalizeSubtitleStyle(),
      burn_subtitles: false,
      safe_frame_enabled: false,
      safe_frame_mode: "auto",
    },
    assets: [],
    episodes: [
      {
        id: epId,
        number: 1,
        title: "第 1 集",
        bgm_clips: [],
        audio_mix: defaultAudioMix(),
        scenes: [
          {
            id: uid(),
            number: 1,
            title: "第 1 场 · 霓虹雨夜",
            shots: [
              {
                id: shot1Id,
                number: 1,
                title: "镜头 1",
                picture_description: "雨夜赛博霓虹街道全景，镜头缓缓推进",
                dialogue_text: "今夜的雨，下得比三年前那晚还要大。",
                picture_takes: [],
                active_picture_id: null,
                voice_takes: [],
                active_voice_id: null,
                subtitle_enabled: true,
                fallback_duration_us: 3_000_000,
              },
              {
                id: shot2Id,
                number: 2,
                title: "镜头 2",
                picture_description: "主角撑伞转身特写，眼神锐利",
                dialogue_text: "你迟到了整整三分钟。",
                picture_takes: [],
                active_picture_id: null,
                voice_takes: [],
                active_voice_id: null,
                subtitle_enabled: true,
                fallback_duration_us: 3_000_000,
              },
              {
                id: shot3Id,
                number: 3,
                title: "镜头 3",
                picture_description: "咖啡馆推门中景，暖黄灯光洒在湿漉漉的地面",
                dialogue_text: "东西我带来了，先看货。",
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

export function blankProject(): Project {
  const project = createInitialProject();
  const scene = project.episodes[0].scenes[0];
  scene.title = "第 1 场";
  scene.shots = [{ ...scene.shots[0], picture_description: "", dialogue_text: "" }];
  return project;
}

const assembledCache = new WeakMap<Project, AssembledShot[]>();

export function normalizeProject(project: Project): Project {
  const next = structuredClone(project);
  next.settings.subtitle_style = normalizeSubtitleStyle(next.settings.subtitle_style);
  next.settings.burn_subtitles = !!next.settings.burn_subtitles;
  next.settings.safe_frame_enabled = !!next.settings.safe_frame_enabled;
  next.settings.audio_fade_ms = Math.min(80, Math.max(0, next.settings.audio_fade_ms ?? 20));
  if (!["auto", "9:16", "16:9"].includes(next.settings.safe_frame_mode ?? "")) {
    next.settings.safe_frame_mode = "auto";
  }
  for (const episode of next.episodes) {
    const shots = episode.scenes.flatMap((scene) => scene.shots);
    shots.forEach((shot, index) => {
      const right = shots[index + 1];
      shot.transition_out = right
        ? clampTransition(shot.transition_out, shotLength(shot, shot.picture_takes.find((t) => t.id === shot.active_picture_id), shot.voice_takes.find((t) => t.id === shot.active_voice_id)), shotLength(right, right.picture_takes.find((t) => t.id === right.active_picture_id), right.voice_takes.find((t) => t.id === right.active_voice_id)))
        : { ...CUT_TRANSITION };
    });
  }
  return next;
}

export function assembleEpisode(project: Project): AssembledShot[] {
  const cached = assembledCache.get(project);
  if (cached) return cached;
  const ep =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  if (!ep) return [];
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
  const out: AssembledShot[] = [];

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
        timeline_start_us: 0,
        duration_us,
        picture_take: picTake,
        picture_asset: picAsset,
        voice_take: voiceTake,
        voice_asset: voiceAsset,
        transition_out: shot.transition_out ?? { ...CUT_TRANSITION },
      });
    }
  }
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1];
    out[i].transition_out = next
      ? clampTransition(out[i].transition_out, out[i].duration_us, next.duration_us)
      : { ...CUT_TRANSITION };
  }
  const placed = placeOnTimeline(out);
  assembledCache.set(project, placed);
  return placed;
}

interface WorkbenchState {
  project: Project;
  projectPath: string | null;
  selectedShotId: string | null;
  playheadUs: number;
  isPlaying: boolean;
  shuttleRate: number;
  timelineZoom: number;
  /** Killer feature: when switching takes, auto-play prev 1s -> current -> next 1s */
  contextLoopEnabled: boolean;
  loopRange: { startUs: number; endUs: number; reviewId?: string } | null;
  toolchain: ToolchainStatus | null;
  toast: { type: "info" | "success" | "error"; text: string } | null;
  busyLabel: string | null;
  editGroup: { key: string; time: number } | null;
  finishEditing: () => void;
  undoStack: Project[];
  redoStack: Project[];

  setToolchain: (status: ToolchainStatus) => void;
  showToast: (type: "info" | "success" | "error", text: string) => void;
  clearToast: () => void;
  setBusy: (label: string | null) => void;
  setPlayheadUs: (us: number) => void;
  setIsPlaying: (playing: boolean) => void;
  setShuttleRate: (rate: number) => void;
  setTimelineZoom: (zoom: number) => void;
  toggleContextLoop: () => void;
  loopReview: (id: string, time: number) => void;
  selectShot: (shotId: string, jumpPlayhead?: boolean) => void;

  loadProject: (project: Project, path: string | null) => void;
  setProjectPath: (path: string | null) => void;
  updateProjectMeta: (patch: {
    name?: string;
    aspect?: string;
    fps?: string;
    audio_fade_ms?: number;
  }) => void;
  applyAlignments: (
    rows: { shotId: string; pictureOut?: number; voiceOut?: number }[],
  ) => void;
  applyDialogueBatch: (rows: { shotId: string; text: string; subtitle?: boolean }[]) => void;
  updatePackaging: (patch: {
    burn_subtitles?: boolean;
    safe_frame_enabled?: boolean;
    safe_frame_mode?: string;
    subtitle_style?: Partial<SubtitleStyle>;
  }) => void;
  updateShotTransition: (shotId: string, transition: ShotTransition) => void;
  applyImportedSubtitles: (dialogueByShot: Record<string, string>) => void;

  undo: () => void;
  redo: () => void;

  saveCut: (name: string) => string;
  renameCut: (id: string, name: string) => void;
  deleteCut: (id: string) => void;
  restoreCut: (id: string) => void;
  addEpisode: () => void;
  selectEpisode: (episodeId: string) => void;
  renameSection: (id: string, title: string) => void;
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
  replaceEpisodeScenes: (scenes: Scene[]) => void;

  attachAssetsToShot: (shotId: string, slot: "picture" | "voice", assets: Asset[]) => void;
  activateTake: (shotId: string, slot: "picture" | "voice", takeId: string) => void;
  updateTake: (
    shotId: string,
    slot: "picture" | "voice",
    takeId: string,
    patch: Partial<
      Pick<Take, "trim_in_us" | "trim_out_us" | "volume" | "rating" | "note" | "label">
    >,
  ) => void;
  deleteTake: (shotId: string, slot: "picture" | "voice", takeId: string) => void;

  relinkAsset: (id: string, replacement: Asset) => void;
  addBgmAssets: (assets: Asset[]) => void;
  updateBgm: (
    bgmId: string,
    patch: Partial<
      Pick<BgmClip, "volume" | "muted" | "timeline_start_us" | "trim_in_us" | "trim_out_us">
    >,
  ) => void;
  deleteBgm: (bgmId: string) => void;
  updateAudioMix: (patch: Partial<AudioMix>) => void;
  toggleTrackMix: (track: "picture" | "voice" | "bgm", key: "muted" | "solo") => void;
}

const initialProject = createInitialProject();
const initialShotId = initialProject.episodes[0]?.scenes[0]?.shots[0]?.id ?? null;

function mutateProject(
  state: WorkbenchState,
  mutator: (draft: Project) => void,
  editKey?: string,
): Partial<WorkbenchState> {
  // Saved cuts are immutable. Avoid multiplying their memory cost by 40 undo steps.
  const clone: Project = structuredClone({
    ...state.project,
    episodes: state.project.episodes.map(({ cuts, ...ep }) => ep),
  });
  clone.episodes.forEach((ep, i) => {
    ep.cuts = state.project.episodes[i].cuts;
  });
  mutator(clone);
  assembledCache.delete(clone);
  clone.updated_at = new Date().toISOString();
  // One slider gesture or a burst of typing occupies one history slot.
  const time = performance.now();
  const continued =
    editKey && state.editGroup?.key === editKey && time - state.editGroup.time < 1500;
  const undoStack = continued ? state.undoStack : [...state.undoStack.slice(-39), state.project];
  return {
    project: clone,
    ...(state.loopRange?.reviewId ? { isPlaying: false, shuttleRate: 0 } : {}),
    editGroup: editKey ? { key: editKey, time } : null,
    loopRange: null,
    undoStack,
    redoStack: [],
  };
}

function findShot(project: Project, shotId: string): Shot | null {
  for (const ep of project.episodes) {
    for (const sc of ep.scenes) {
      const found = sc.shots.find((s) => s.id === shotId);
      if (found) return found;
    }
  }
  return null;
}

function getActiveEp(project: Project): Episode | null {
  return (
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0] ?? null
  );
}

function restoreSelection(project: Project, selected: string | null) {
  const shots = assembleEpisode(project);
  const shot = shots.find((s) => s.shot_id === selected) ?? shots[0];
  return {
    project,
    editGroup: null,
    selectedShotId: shot?.shot_id ?? null,
    playheadUs: shot?.timeline_start_us ?? 0,
    isPlaying: false,
    shuttleRate: 0,
    loopRange: null,
  };
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  project: initialProject,
  editGroup: null,
  finishEditing: () => set((s) => (s.editGroup ? { editGroup: null } : s)),
  projectPath: null,
  selectedShotId: initialShotId,
  playheadUs: 0,
  isPlaying: false,
  shuttleRate: 0,
  timelineZoom: readUiMemory().timelineZoom,
  contextLoopEnabled: true,
  loopRange: null,
  toolchain: null,
  toast: null,
  busyLabel: null,
  undoStack: [],
  redoStack: [],

  setToolchain: (toolchain) => set({ toolchain }),
  showToast: (type, text) => set({ toast: { type, text } }),
  clearToast: () => set({ toast: null }),
  setBusy: (busyLabel) => set({ busyLabel }),
  setPlayheadUs: (playheadUs) => set({ playheadUs: Math.max(0, playheadUs) }),
  setIsPlaying: (isPlaying) =>
    set({ isPlaying, shuttleRate: isPlaying ? 1 : 0, loopRange: null }),
  setShuttleRate: (rate) =>
    set({
      shuttleRate: rate,
      isPlaying: rate !== 0,
      loopRange: null,
    }),
  setTimelineZoom: (zoom) => {
    const timelineZoom = Math.min(240, Math.max(24, Math.round(zoom)));
    writeUiMemory({ timelineZoom });
    set({ timelineZoom });
  },
  loopReview: (reviewId, time) =>
    set((state) => {
      const shots = assembleEpisode(state.project);
      const last = shots[shots.length - 1];
      const total = last ? last.timeline_start_us + last.duration_us : 0;
      const startUs = Math.max(0, time - 1e6);
      const endUs = Math.min(total, time + 1e6);
      return {
        isPlaying: true,
        shuttleRate: 1,
        playheadUs: startUs,
        loopRange: { startUs, endUs, reviewId },
      };
    }),
  toggleContextLoop: () =>
    set((s) => ({
      contextLoopEnabled: !s.contextLoopEnabled,
      loopRange: s.loopRange?.reviewId ? s.loopRange : null,
    })),

  selectShot: (shotId, jumpPlayhead = true) => {
    const assembled = assembleEpisode(get().project);
    const target = assembled.find((s) => s.shot_id === shotId);
    set({
      loopRange: null,
      selectedShotId: shotId,
      ...(jumpPlayhead && target ? { playheadUs: target.timeline_start_us } : {}),
    });
  },

  loadProject: (project, path) => {
    const normalized = normalizeProjectMix(normalizeProject(project));
    set({
      ...restoreSelection(normalized, null),
      projectPath: path,
      undoStack: [],
      redoStack: [],
    });
  },

  setProjectPath: (projectPath) => set({ projectPath }),

  updateProjectMeta: (patch) =>
    set((state) =>
      mutateProject(
        state,
        (p) => {
          if (patch.name !== undefined) p.name = patch.name;
          if (patch.fps !== undefined) p.settings.fps = patch.fps;
          if (patch.audio_fade_ms !== undefined)
            p.settings.audio_fade_ms = Math.min(80, Math.max(0, Math.round(patch.audio_fade_ms)));
          if (patch.aspect !== undefined) {
            p.settings.aspect = patch.aspect;
            if (patch.aspect === "16:9") {
              p.settings.width = 1920;
              p.settings.height = 1080;
            } else if (patch.aspect === "1:1") {
              p.settings.width = 1080;
              p.settings.height = 1080;
            } else {
              p.settings.width = 1080;
              p.settings.height = 1920;
            }
          }
        },
        patch.name !== undefined ? "name" : undefined,
      ),
    ),

  updatePackaging: (patch) =>
    set((state) =>
      mutateProject(state, (p) => {
        if (patch.burn_subtitles !== undefined) p.settings.burn_subtitles = patch.burn_subtitles;
        if (patch.safe_frame_enabled !== undefined)
          p.settings.safe_frame_enabled = patch.safe_frame_enabled;
        if (patch.safe_frame_mode !== undefined) p.settings.safe_frame_mode = patch.safe_frame_mode;
        if (patch.subtitle_style)
          p.settings.subtitle_style = normalizeSubtitleStyle({
            ...p.settings.subtitle_style,
            ...patch.subtitle_style,
          });
      }),
    ),

  updateShotTransition: (shotId, transition) =>
    set((state) =>
      mutateProject(state, (p) => {
        const assembled = assembleEpisode(p);
        const index = assembled.findIndex((shot) => shot.shot_id === shotId);
        const shot = findShot(p, shotId);
        if (!shot || index < 0) return;
        const next = assembled[index + 1];
        shot.transition_out = next
          ? clampTransition(transition, assembled[index].duration_us, next.duration_us)
          : { ...CUT_TRANSITION };
      }),
    ),

  applyImportedSubtitles: (dialogueByShot) =>
    set((state) =>
      mutateProject(state, (p) => {
        for (const episode of p.episodes) {
          for (const scene of episode.scenes) {
            for (const shot of scene.shots) {
              const text = dialogueByShot[shot.id];
              if (text) {
                shot.dialogue_text = text;
                shot.subtitle_enabled = true;
              }
            }
          }
        }
      }),
    ),

  undo: () =>
    set((state) => {
      if (state.undoStack.length === 0) return state;
      const previous = state.undoStack[state.undoStack.length - 1];
      return {
        ...restoreSelection(previous, state.selectedShotId),
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack.slice(-39), state.project],
      };
    }),

  redo: () =>
    set((state) => {
      if (state.redoStack.length === 0) return state;
      const next = state.redoStack[state.redoStack.length - 1];
      return {
        ...restoreSelection(next, state.selectedShotId),
        redoStack: state.redoStack.slice(0, -1),
        undoStack: [...state.undoStack.slice(-39), state.project],
      };
    }),

  saveCut: (name) => {
    const current = getActiveEp(get().project);
    if (!current || !name.trim()) return "";
    const cut = snapshot(current, name.trim());
    set((s) =>
      mutateProject(s, (p) => {
        const ep = getActiveEp(p)!;
        ep.cuts = [cut, ...(ep.cuts ?? [])];
      }),
    );
    return cut.id;
  },

  renameCut: (id, name) =>
    set((s) =>
      mutateProject(s, (p) => {
        const ep = getActiveEp(p)!;
        ep.cuts = ep.cuts?.map((c) => (c.id === id ? { ...c, name: name.trim() || c.name } : c));
      }),
    ),

  deleteCut: (id) =>
    set((s) =>
      mutateProject(s, (p) => {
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
      const next = mutateProject(state, (p) => {
        const ep = getActiveEp(p)!;
        if (!saved) {
          const safety = snapshot(current, "恢复前 · " + new Date().toLocaleString());
          ep.cuts = [safety, ...(ep.cuts ?? [])];
        }
        ep.scenes = structuredClone(cut.scenes);
        ep.bgm_clips = structuredClone(cut.bgm_clips);
        ep.audio_mix = structuredClone(normalizeAudioMix(cut.audio_mix));
      });
      return { ...next, ...restoreSelection(next.project!, state.selectedShotId) };
    }),

  addEpisode: () =>
    set((state) => {
      const epId = uid();
      const shotId = uid();
      const next = mutateProject(state, (p) => {
        const num = p.episodes.length + 1;
        p.episodes.push({
          id: epId,
          number: num,
          title: `第 ${num} 集`,
          bgm_clips: [],
          audio_mix: defaultAudioMix(),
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

  selectEpisode: (episodeId) =>
    set((state) => {
      if (state.project.active_episode_id === episodeId) return state;
      const ep = state.project.episodes.find((e) => e.id === episodeId);
      if (!ep) return state;
      const firstShot = ep.scenes.flatMap((sc) => sc.shots)[0]?.id ?? null;
      return {
        editGroup: null,
        project: { ...state.project, active_episode_id: episodeId },
        selectedShotId: firstShot,
        playheadUs: 0,
        isPlaying: false,
        shuttleRate: 0,
        loopRange: null,
      };
    }),

  renameSection: (id, title) =>
    set((state) => {
      const ep = getActiveEp(state.project);
      const section = ep?.id === id ? ep : ep?.scenes.find((sc) => sc.id === id);
      const name = title.trim();
      if (!section || !name || name === section.title) return state;
      return mutateProject(state, (p) => {
        const active = getActiveEp(p)!;
        const target = active.id === id ? active : active.scenes.find((sc) => sc.id === id)!;
        target.title = name;
      });
    }),

  duplicateShot: (id) =>
    set((state) => {
      const source = findShot(state.project, id);
      if (!source) return state;
      const copyId = uid();
      const next = mutateProject(state, (p) => {
        const sc = getActiveEp(p)?.scenes.find((s) => s.shots.some((shot) => shot.id === id));
        if (!sc) return;
        const idx = sc.shots.findIndex((shot) => shot.id === id);
        const copy = structuredClone(source);
        copy.id = copyId;
        // A duplicate is a new shot, not a second assignment to fix the same issue.
        copy.review_marks = [];
        copy.title += " · 副本";
        for (const take of [...copy.picture_takes, ...copy.voice_takes]) {
          const key = uid();
          if (take.id === copy.active_picture_id) copy.active_picture_id = key;
          if (take.id === copy.active_voice_id) copy.active_voice_id = key;
          take.id = key;
        }
        sc.shots.splice(idx + 1, 0, copy);
        sc.shots.forEach((shot, i) => {
          shot.number = i + 1;
        });
      });
      return { ...next, ...restoreSelection(next.project!, copyId) };
    }),

  addScene: () =>
    set((state) => {
      const shotId = uid();
      const next = mutateProject(state, (p) => {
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
      const next = mutateProject(state, (p) => {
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

  deleteShot: (shotId) =>
    set((state) => {
      const next = mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        for (const sc of ep.scenes) {
          sc.shots = sc.shots.filter((s) => s.id !== shotId);
          sc.shots.forEach((s, i) => {
            s.number = i + 1;
          });
        }
      });
      const proj = next.project ?? state.project;
      const idx = assembleEpisode(state.project).findIndex((s) => s.shot_id === shotId);
      const remaining = assembleEpisode(proj);
      const fallback = remaining[Math.min(idx, remaining.length - 1)]?.shot_id ?? null;
      return {
        ...next,
        ...restoreSelection(
          proj,
          state.selectedShotId === shotId ? fallback : state.selectedShotId,
        ),
      };
    }),

  moveShot: (shotId, direction) =>
    set((state) => {
      const next = mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        for (const sc of ep.scenes) {
          const idx = sc.shots.findIndex((s) => s.id === shotId);
          if (idx === -1) continue;
          const target = idx + direction;
          if (target < 0 || target >= sc.shots.length) return;
          const [item] = sc.shots.splice(idx, 1);
          sc.shots.splice(target, 0, item);
          sc.shots.forEach((s, i) => {
            s.number = i + 1;
          });
          return;
        }
      });
      return { ...next, ...restoreSelection(next.project!, shotId) };
    }),

  putReview: (shotId, mark) =>
    set((state) =>
      mutateProject(state, (p) => {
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
      mutateProject(state, (p) => {
        const shot = findShot(p, shotId);
        if (shot) shot.review_marks = shot.review_marks?.filter((m) => m.id !== id);
      }),
    ),

  applyAlignments: (rows) =>
    set((state) =>
      mutateProject(state, (p) => {
        for (const row of rows) {
          const shot = findShot(p, row.shotId);
          if (!shot) continue;
          if (row.pictureOut !== undefined) {
            const take = shot.picture_takes.find((t) => t.id === shot.active_picture_id);
            if (take) take.trim_out_us = Math.max(take.trim_in_us + 100_000, row.pictureOut);
          }
          if (row.voiceOut !== undefined) {
            const take = shot.voice_takes.find((t) => t.id === shot.active_voice_id);
            if (take) take.trim_out_us = Math.max(take.trim_in_us + 100_000, row.voiceOut);
          }
        }
      }),
    ),

  applyDialogueBatch: (rows) =>
    set((state) =>
      mutateProject(state, (p) => {
        for (const row of rows) {
          const shot = findShot(p, row.shotId);
          if (!shot) continue;
          shot.dialogue_text = row.text;
          if (row.subtitle !== undefined) shot.subtitle_enabled = row.subtitle;
        }
      }),
    ),

  updateShotText: (shotId, patch) =>
    set((state) =>
      mutateProject(
        state,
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

  replaceEpisodeScenes: (scenes) =>
    set((state) => {
      const next = mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.scenes = scenes;
      });
      const firstShot = scenes[0]?.shots[0]?.id ?? null;
      return { ...next, ...restoreSelection(next.project!, firstShot) };
    }),

  attachAssetsToShot: (shotId, slot, assets) =>
    set((state) =>
      mutateProject(state, (p) => {
        const shot = findShot(p, shotId);
        if (!shot) return;
        for (const asset of assets) {
          if (!p.assets.some((a) => a.id === asset.id)) {
            p.assets.push(asset);
          }
          const list = slot === "picture" ? shot.picture_takes : shot.voice_takes;
          const take: Take = {
            id: uid(),
            asset_id: asset.id,
            label: `v${1 + list.reduce((max, t) => Math.max(max, Number(t.label.slice(1)) || 0), 0)}`,
            trim_in_us: 0,
            trim_out_us: asset.duration_us,
            volume: 1.0,
            rating: "normal",
            note: "",
            created_at: new Date().toISOString(),
          };
          list.push(take);
          if (slot === "picture") {
            shot.active_picture_id = take.id;
          } else {
            shot.active_voice_id = take.id;
          }
        }
      }),
    ),

  activateTake: (shotId, slot, takeId) =>
    set((state) => {
      const current = findShot(state.project, shotId);
      if (!current) return state;
      const same =
        (slot === "picture" ? current.active_picture_id : current.active_voice_id) === takeId;
      const next = same
        ? { project: state.project }
        : mutateProject(state, (p) => {
            const shot = findShot(p, shotId);
            if (!shot) return;
            if (slot === "picture") {
              shot.active_picture_id = takeId;
            } else {
              shot.active_voice_id = takeId;
            }
          });
      const shots = assembleEpisode(next.project!);
      const index = shots.findIndex((s) => s.shot_id === shotId);
      const shot = shots[index];
      if (!shot) return state;
      const startUs = shot.timeline_start_us - Math.min(1e6, shots[index - 1]?.duration_us ?? 0);
      const endUs =
        shot.timeline_start_us +
        shot.duration_us +
        Math.min(1e6, shots[index + 1]?.duration_us ?? 0);
      return {
        ...next,
        selectedShotId: shotId,
        playheadUs: state.contextLoopEnabled ? startUs : shot.timeline_start_us,
        isPlaying: state.contextLoopEnabled,
        shuttleRate: state.contextLoopEnabled ? 1 : 0,
        loopRange: state.contextLoopEnabled ? { startUs, endUs } : null,
      };
    }),

  updateTake: (shotId, slot, takeId, patch) =>
    set((state) =>
      mutateProject(
        state,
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
      mutateProject(state, (p) => {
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

  relinkAsset: (id, replacement) =>
    set((state) =>
      mutateProject(state, (p) => {
        const index = p.assets.findIndex((a) => a.id === id);
        if (index >= 0) p.assets[index] = { ...replacement, id };
      }),
    ),

  addBgmAssets: (assets) =>
    set((state) =>
      mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        for (const asset of assets) {
          if (!p.assets.some((a) => a.id === asset.id)) {
            p.assets.push(asset);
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
      mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.bgm_clips = ep.bgm_clips.filter((b) => b.id !== bgmId);
      }),
    ),

  updateAudioMix: (patch) =>
    set((state) =>
      mutateProject(
        state,
        (p) => {
          const ep = getActiveEp(p);
          if (!ep) return;
          ep.audio_mix = normalizeAudioMix({ ...normalizeAudioMix(ep.audio_mix), ...patch });
        },
        "audio-mix",
      ),
    ),

  toggleTrackMix: (track, key) =>
    set((state) =>
      mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        const mix = normalizeAudioMix(ep.audio_mix);
        mix[track] = { ...mix[track], [key]: !mix[track][key] };
        ep.audio_mix = mix;
      }),
    ),
}));
