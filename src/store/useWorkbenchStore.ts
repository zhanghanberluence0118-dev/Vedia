import { create } from "zustand";
import { uid } from "../lib/time";
import type {
  AssembledShot,
  Asset,
  BgmClip,
  Episode,
  Project,
  Scene,
  Shot,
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

export function assembleEpisode(project: Project): AssembledShot[] {
  const ep =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  if (!ep) return [];
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
  const out: AssembledShot[] = [];
  let cursor = 0;

  for (const scene of ep.scenes) {
    for (const shot of scene.shots) {
      const picTake =
        shot.picture_takes.find((t) => t.id === shot.active_picture_id) ?? null;
      const picAsset = picTake ? assetMap.get(picTake.asset_id) ?? null : null;
      const voiceTake =
        shot.voice_takes.find((t) => t.id === shot.active_voice_id) ?? null;
      const voiceAsset = voiceTake ? assetMap.get(voiceTake.asset_id) ?? null : null;

      const picDur = picTake ? Math.max(100_000, picTake.trim_out_us - picTake.trim_in_us) : null;
      const voiceDur = voiceTake
        ? Math.max(100_000, voiceTake.trim_out_us - voiceTake.trim_in_us)
        : null;
      const duration_us = picDur ?? voiceDur ?? Math.max(500_000, shot.fallback_duration_us);

      out.push({
        shot_id: shot.id,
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
  return out;
}

interface WorkbenchState {
  project: Project;
  projectPath: string | null;
  selectedShotId: string | null;
  playheadUs: number;
  isPlaying: boolean;
  /** Killer feature: when switching takes, auto-play prev 1s -> current -> next 1s */
  contextLoopEnabled: boolean;
  contextLoopTrigger: number;
  toolchain: ToolchainStatus | null;
  toast: { type: "info" | "success" | "error"; text: string } | null;
  busyLabel: string | null;
  undoStack: Project[];
  redoStack: Project[];

  setToolchain: (status: ToolchainStatus) => void;
  showToast: (type: "info" | "success" | "error", text: string) => void;
  clearToast: () => void;
  setBusy: (label: string | null) => void;
  setPlayheadUs: (us: number) => void;
  setIsPlaying: (playing: boolean) => void;
  toggleContextLoop: () => void;
  selectShot: (shotId: string, jumpPlayhead?: boolean) => void;

  loadProject: (project: Project, path: string | null) => void;
  setProjectPath: (path: string | null) => void;
  updateProjectMeta: (patch: { name?: string; aspect?: string; fps?: string }) => void;

  undo: () => void;
  redo: () => void;

  addEpisode: () => void;
  selectEpisode: (episodeId: string) => void;
  addScene: () => void;
  addShot: (sceneId: string) => void;
  deleteShot: (shotId: string) => void;
  moveShot: (shotId: string, direction: -1 | 1) => void;
  updateShotText: (
    shotId: string,
    patch: { title?: string; picture_description?: string; dialogue_text?: string; subtitle_enabled?: boolean }
  ) => void;
  replaceEpisodeScenes: (scenes: Scene[]) => void;

  attachAssetsToShot: (shotId: string, slot: "picture" | "voice", assets: Asset[]) => void;
  activateTake: (shotId: string, slot: "picture" | "voice", takeId: string) => void;
  updateTake: (
    shotId: string,
    slot: "picture" | "voice",
    takeId: string,
    patch: Partial<Pick<Take, "trim_in_us" | "trim_out_us" | "volume" | "rating" | "note" | "label">>
  ) => void;
  deleteTake: (shotId: string, slot: "picture" | "voice", takeId: string) => void;

  addBgmAssets: (assets: Asset[]) => void;
  updateBgm: (bgmId: string, patch: Partial<Pick<BgmClip, "volume" | "muted" | "timeline_start_us">>) => void;
  deleteBgm: (bgmId: string) => void;
}

const initialProject = createInitialProject();
const initialShotId = initialProject.episodes[0]?.scenes[0]?.shots[0]?.id ?? null;

function mutateProject(
  state: WorkbenchState,
  mutator: (draft: Project) => void
): Partial<WorkbenchState> {
  const clone: Project = JSON.parse(JSON.stringify(state.project));
  mutator(clone);
  clone.updated_at = new Date().toISOString();
  const undoStack = [...state.undoStack.slice(-39), state.project];
  return {
    project: clone,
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
  return project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0] ?? null;
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  project: initialProject,
  projectPath: null,
  selectedShotId: initialShotId,
  playheadUs: 0,
  isPlaying: false,
  contextLoopEnabled: true,
  contextLoopTrigger: 0,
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
  setIsPlaying: (isPlaying) => set({ isPlaying }),
  toggleContextLoop: () => set((s) => ({ contextLoopEnabled: !s.contextLoopEnabled })),

  selectShot: (shotId, jumpPlayhead = true) => {
    const assembled = assembleEpisode(get().project);
    const target = assembled.find((s) => s.shot_id === shotId);
    set({
      selectedShotId: shotId,
      ...(jumpPlayhead && target ? { playheadUs: target.timeline_start_us } : {}),
    });
  },

  loadProject: (project, path) => {
    const firstShot =
      project.episodes.find((e) => e.id === project.active_episode_id)?.scenes[0]?.shots[0]?.id ??
      project.episodes[0]?.scenes[0]?.shots[0]?.id ??
      null;
    set({
      project,
      projectPath: path,
      selectedShotId: firstShot,
      playheadUs: 0,
      isPlaying: false,
      undoStack: [],
      redoStack: [],
    });
  },

  setProjectPath: (projectPath) => set({ projectPath }),

  updateProjectMeta: (patch) =>
    set((state) =>
      mutateProject(state, (p) => {
        if (patch.name !== undefined) p.name = patch.name;
        if (patch.fps !== undefined) p.settings.fps = patch.fps;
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
      })
    ),

  undo: () =>
    set((state) => {
      if (state.undoStack.length === 0) return state;
      const previous = state.undoStack[state.undoStack.length - 1];
      return {
        project: previous,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack.slice(-39), state.project],
      };
    }),

  redo: () =>
    set((state) => {
      if (state.redoStack.length === 0) return state;
      const next = state.redoStack[state.redoStack.length - 1];
      return {
        project: next,
        redoStack: state.redoStack.slice(0, -1),
        undoStack: [...state.undoStack.slice(-39), state.project],
      };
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
      return { ...next, selectedShotId: shotId, playheadUs: 0 };
    }),

  selectEpisode: (episodeId) =>
    set((state) => {
      const ep = state.project.episodes.find((e) => e.id === episodeId);
      if (!ep) return state;
      const firstShot = ep.scenes[0]?.shots[0]?.id ?? null;
      return {
        project: { ...state.project, active_episode_id: episodeId },
        selectedShotId: firstShot,
        playheadUs: 0,
        isPlaying: false,
      };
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
      return { ...next, selectedShotId: shotId };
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
      return { ...next, selectedShotId: shotId };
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
      const fallback = getActiveEp(proj)?.scenes.flatMap((s) => s.shots)[0]?.id ?? null;
      return {
        ...next,
        selectedShotId: state.selectedShotId === shotId ? fallback : state.selectedShotId,
      };
    }),

  moveShot: (shotId, direction) =>
    set((state) =>
      mutateProject(state, (p) => {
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
      })
    ),

  updateShotText: (shotId, patch) =>
    set((state) =>
      mutateProject(state, (p) => {
        const shot = findShot(p, shotId);
        if (!shot) return;
        if (patch.title !== undefined) shot.title = patch.title;
        if (patch.picture_description !== undefined)
          shot.picture_description = patch.picture_description;
        if (patch.dialogue_text !== undefined) shot.dialogue_text = patch.dialogue_text;
        if (patch.subtitle_enabled !== undefined) shot.subtitle_enabled = patch.subtitle_enabled;
      })
    ),

  replaceEpisodeScenes: (scenes) =>
    set((state) => {
      const next = mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.scenes = scenes;
      });
      const firstShot = scenes[0]?.shots[0]?.id ?? null;
      return { ...next, selectedShotId: firstShot, playheadUs: 0 };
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
            label: `v${list.length + 1}`,
            trim_in_us: 0,
            trim_out_us: Math.max(500_000, asset.duration_us),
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
      })
    ),

  activateTake: (shotId, slot, takeId) =>
    set((state) => {
      const next = mutateProject(state, (p) => {
        const shot = findShot(p, shotId);
        if (!shot) return;
        if (slot === "picture") {
          shot.active_picture_id = takeId;
        } else {
          shot.active_voice_id = takeId;
        }
      });
      return {
        ...next,
        contextLoopTrigger: state.contextLoopEnabled
          ? state.contextLoopTrigger + 1
          : state.contextLoopTrigger,
      };
    }),

  updateTake: (shotId, slot, takeId, patch) =>
    set((state) =>
      mutateProject(state, (p) => {
        const shot = findShot(p, shotId);
        if (!shot) return;
        const list = slot === "picture" ? shot.picture_takes : shot.voice_takes;
        const take = list.find((t) => t.id === takeId);
        if (!take) return;
        Object.assign(take, patch);
      })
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
      })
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
            trim_out_us: Math.max(1_000_000, asset.duration_us),
            volume: 0.25,
            muted: false,
          });
        }
      })
    ),

  updateBgm: (bgmId, patch) =>
    set((state) =>
      mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        const bgm = ep?.bgm_clips.find((b) => b.id === bgmId);
        if (!bgm) return;
        Object.assign(bgm, patch);
      })
    ),

  deleteBgm: (bgmId) =>
    set((state) =>
      mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.bgm_clips = ep.bgm_clips.filter((b) => b.id !== bgmId);
      })
    ),
}));
