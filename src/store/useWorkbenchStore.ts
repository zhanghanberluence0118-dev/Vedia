import { clampSpeed, snapshot, sameCut, shotLength } from "../lib/cuts";
import {
  applyShotSpeed,
  moveSelectedShots,
  normalizeProject,
  rippleDeleteShots,
  splitShotAt,
} from "../lib/edit";
import { create } from "zustand";
import { uid } from "../lib/time";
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
                speed: 1,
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
                speed: 1,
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
                speed: 1,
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

export function assembleEpisode(project: Project): AssembledShot[] {
  const ep =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  if (!ep) return [];
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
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
        speed: clampSpeed(shot.speed),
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
  selectedShotIds: string[];
  playheadUs: number;
  isPlaying: boolean;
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
  undoLabels: string[];
  redoLabels: string[];

  setToolchain: (status: ToolchainStatus) => void;
  showToast: (type: "info" | "success" | "error", text: string) => void;
  clearToast: () => void;
  setBusy: (label: string | null) => void;
  setPlayheadUs: (us: number) => void;
  setIsPlaying: (playing: boolean) => void;
  toggleContextLoop: () => void;
  loopReview: (id: string, time: number) => void;
  selectShot: (
    shotId: string,
    jumpPlayhead?: boolean,
    modifiers?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean },
  ) => void;

  loadProject: (project: Project, path: string | null) => void;
  setProjectPath: (path: string | null) => void;
  updateProjectMeta: (patch: { name?: string; aspect?: string; fps?: string }) => void;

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
  rippleDelete: (shotIds?: string[]) => void;
  splitAtPlayhead: () => void;
  setShotSpeed: (shotIds: string[], speed: number) => void;
  moveShot: (shotId: string, direction: -1 | 1) => void;
  moveSelected: (direction: -1 | 1) => void;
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
}

const initialProject = createInitialProject();
const initialShotId = initialProject.episodes[0]?.scenes[0]?.shots[0]?.id ?? null;

function mutateProject(
  state: WorkbenchState,
  mutator: (draft: Project) => void,
  editKey?: string,
  label = "编辑",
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
  clone.updated_at = new Date().toISOString();
  // One slider gesture or a burst of typing occupies one history slot.
  const time = performance.now();
  const continued =
    editKey && state.editGroup?.key === editKey && time - state.editGroup.time < 1500;
  const undoStack = continued ? state.undoStack : [...state.undoStack.slice(-39), state.project];
  const undoLabels = continued ? state.undoLabels : [...state.undoLabels.slice(-39), label];
  return {
    project: clone,
    ...(state.loopRange?.reviewId ? { isPlaying: false } : {}),
    editGroup: editKey ? { key: editKey, time } : null,
    loopRange: null,
    undoStack,
    undoLabels,
    redoStack: [],
    redoLabels: [],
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

function restoreSelection(project: Project, selected: string | null, selectedIds?: string[]) {
  const shots = assembleEpisode(project);
  const shot = shots.find((s) => s.shot_id === selected) ?? shots[0];
  const remaining = new Set(shots.map((s) => s.shot_id));
  const ids = (selectedIds ?? (shot ? [shot.shot_id] : [])).filter((id) => remaining.has(id));
  return {
    project,
    editGroup: null,
    selectedShotId: shot?.shot_id ?? null,
    selectedShotIds: ids.length ? ids : shot ? [shot.shot_id] : [],
    playheadUs: shot?.timeline_start_us ?? 0,
    isPlaying: false,
    loopRange: null,
  };
}

function selectionAfterDelete(project: Project, previous: AssembledShot[], removed: Set<string>) {
  const remaining = assembleEpisode(project);
  if (!remaining.length) {
    return { selectedShotId: null, selectedShotIds: [] as string[], playheadUs: 0 };
  }
  const firstRemoved = previous.findIndex((shot) => removed.has(shot.shot_id));
  const fallback =
    remaining[Math.min(Math.max(firstRemoved, 0), remaining.length - 1)] ?? remaining[0];
  const playheadUs = Math.min(
    fallback.timeline_start_us,
    remaining.reduce((sum, shot) => sum + shot.duration_us, 0),
  );
  return {
    selectedShotId: fallback.shot_id,
    selectedShotIds: [fallback.shot_id],
    playheadUs,
  };
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  project: initialProject,
  editGroup: null,
  finishEditing: () => set((s) => (s.editGroup ? { editGroup: null } : s)),
  projectPath: null,
  selectedShotId: initialShotId,
  selectedShotIds: initialShotId ? [initialShotId] : [],
  playheadUs: 0,
  isPlaying: false,
  contextLoopEnabled: true,
  loopRange: null,
  toolchain: null,
  toast: null,
  busyLabel: null,
  undoStack: [],
  redoStack: [],
  undoLabels: [],
  redoLabels: [],

  setToolchain: (toolchain) => set({ toolchain }),
  showToast: (type, text) => set({ toast: { type, text } }),
  clearToast: () => set({ toast: null }),
  setBusy: (busyLabel) => set({ busyLabel }),
  setPlayheadUs: (playheadUs) => set({ playheadUs: Math.max(0, playheadUs) }),
  setIsPlaying: (isPlaying) => set({ isPlaying, loopRange: null }),
  loopReview: (reviewId, time) =>
    set((state) => {
      const total = assembleEpisode(state.project).reduce((sum, s) => sum + s.duration_us, 0);
      const startUs = Math.max(0, time - 1e6);
      const endUs = Math.min(total, time + 1e6);
      return { isPlaying: true, playheadUs: startUs, loopRange: { startUs, endUs, reviewId } };
    }),
  toggleContextLoop: () =>
    set((s) => ({
      contextLoopEnabled: !s.contextLoopEnabled,
      loopRange: s.loopRange?.reviewId ? s.loopRange : null,
    })),

  selectShot: (shotId, jumpPlayhead = true, modifiers) => {
    const assembled = assembleEpisode(get().project);
    const target = assembled.find((s) => s.shot_id === shotId);
    const ids = assembled.map((s) => s.shot_id);
    set((state) => {
      let selectedShotIds = [shotId];
      if (modifiers?.shiftKey && state.selectedShotId) {
        const from = ids.indexOf(state.selectedShotId);
        const to = ids.indexOf(shotId);
        if (from >= 0 && to >= 0) {
          const [start, end] = from < to ? [from, to] : [to, from];
          selectedShotIds = ids.slice(start, end + 1);
        }
      } else if (modifiers?.metaKey || modifiers?.ctrlKey) {
        const current = new Set(state.selectedShotIds);
        if (current.has(shotId) && current.size > 1) current.delete(shotId);
        else current.add(shotId);
        selectedShotIds = ids.filter((id) => current.has(id));
      }
      return {
        loopRange: null,
        selectedShotId: shotId,
        selectedShotIds,
        ...(jumpPlayhead && target && !modifiers?.shiftKey && !modifiers?.metaKey && !modifiers?.ctrlKey
          ? { playheadUs: target.timeline_start_us }
          : {}),
      };
    });
  },

  loadProject: (project, path) => {
    const next = normalizeProject(project);
    set({
      ...restoreSelection(next, null),
      projectPath: path,
      undoStack: [],
      redoStack: [],
      undoLabels: [],
      redoLabels: [],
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
        "修改工程",
      ),
    ),

  undo: () =>
    set((state) => {
      if (state.undoStack.length === 0) return state;
      const previous = state.undoStack[state.undoStack.length - 1];
      const label = state.undoLabels[state.undoLabels.length - 1] ?? "编辑";
      return {
        ...restoreSelection(previous, state.selectedShotId, state.selectedShotIds),
        undoStack: state.undoStack.slice(0, -1),
        undoLabels: state.undoLabels.slice(0, -1),
        redoStack: [...state.redoStack.slice(-39), state.project],
        redoLabels: [...state.redoLabels.slice(-39), label],
      };
    }),

  redo: () =>
    set((state) => {
      if (state.redoStack.length === 0) return state;
      const next = state.redoStack[state.redoStack.length - 1];
      const label = state.redoLabels[state.redoLabels.length - 1] ?? "编辑";
      return {
        ...restoreSelection(next, state.selectedShotId, state.selectedShotIds),
        redoStack: state.redoStack.slice(0, -1),
        redoLabels: state.redoLabels.slice(0, -1),
        undoStack: [...state.undoStack.slice(-39), state.project],
        undoLabels: [...state.undoLabels.slice(-39), label],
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
      }, undefined, "保存方案"),
    );
    return cut.id;
  },

  renameCut: (id, name) =>
    set((s) =>
      mutateProject(s, (p) => {
        const ep = getActiveEp(p)!;
        ep.cuts = ep.cuts?.map((c) => (c.id === id ? { ...c, name: name.trim() || c.name } : c));
      }, undefined, "重命名方案"),
    ),

  deleteCut: (id) =>
    set((s) =>
      mutateProject(s, (p) => {
        const ep = getActiveEp(p)!;
        ep.cuts = ep.cuts?.filter((c) => c.id !== id);
      }, undefined, "删除方案"),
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
      }, undefined, "恢复方案");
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
                  speed: 1,
                },
              ],
            },
          ],
        });
        p.active_episode_id = epId;
      }, undefined, "新建一集");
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
        selectedShotIds: firstShot ? [firstShot] : [],
        playheadUs: 0,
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
      return mutateProject(state, (p) => {
        const active = getActiveEp(p)!;
        const target = active.id === id ? active : active.scenes.find((sc) => sc.id === id)!;
        target.title = name;
      }, undefined, "重命名");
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
      }, undefined, "复制镜头");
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
              speed: 1,
            },
          ],
        });
      }, undefined, "新建场次");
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
          speed: 1,
        });
      }, undefined, "新建镜头");
      return { ...next, ...restoreSelection(next.project!, shotId) };
    }),

  deleteShot: (shotId) => get().rippleDelete([shotId]),

  rippleDelete: (shotIds) =>
    set((state) => {
      const ids = shotIds?.length
        ? shotIds
        : state.selectedShotIds.length
          ? state.selectedShotIds
          : state.selectedShotId
            ? [state.selectedShotId]
            : [];
      if (!ids.length) {
        get().showToast("info", "请先选择要删除的镜头");
        return state;
      }
      const previous = assembleEpisode(state.project);
      const next = mutateProject(
        state,
        (p) => {
          rippleDeleteShots(p, ids);
        },
        undefined,
        ids.length > 1 ? "批量删除" : "波纹删除",
      );
      const proj = next.project ?? state.project;
      const keep =
        state.selectedShotId && !ids.includes(state.selectedShotId)
          ? restoreSelection(proj, state.selectedShotId, state.selectedShotIds)
          : { ...restoreSelection(proj, null), ...selectionAfterDelete(proj, previous, new Set(ids)) };
      return { ...next, ...keep, isPlaying: false };
    }),

  splitAtPlayhead: () =>
    set((state) => {
      const shots = assembleEpisode(state.project);
      const playhead = state.playheadUs;
      const target = shots.find(
        (shot) =>
          playhead > shot.timeline_start_us && playhead < shot.timeline_start_us + shot.duration_us,
      );
      if (!target) {
        get().showToast("info", "播放头不在镜头内部，无法切分");
        return state;
      }
      const preview = structuredClone(state.project);
      const check = splitShotAt(
        preview,
        target.shot_id,
        playhead - target.timeline_start_us,
        target.duration_us,
      );
      if ("error" in check) {
        get().showToast("info", check.error);
        return state;
      }
      let rightId = "";
      const next = mutateProject(
        state,
        (p) => {
          const result = splitShotAt(
            p,
            target.shot_id,
            playhead - target.timeline_start_us,
            target.duration_us,
          );
          if (!("error" in result)) rightId = result.rightId;
        },
        undefined,
        "切分镜头",
      );
      return {
        ...next,
        selectedShotId: rightId,
        selectedShotIds: [rightId],
        playheadUs: playhead,
        isPlaying: false,
      };
    }),

  setShotSpeed: (shotIds, speed) =>
    set((state) => {
      const ids = shotIds.length
        ? shotIds
        : state.selectedShotIds.length
          ? state.selectedShotIds
          : state.selectedShotId
            ? [state.selectedShotId]
            : [];
      if (!ids.length) return state;
      const nextSpeed = clampSpeed(speed);
      if (!Number.isFinite(speed) || speed < 0.5 || speed > 2) {
        get().showToast("info", "变速范围是 0.5x–2.0x");
      }
      const unchanged = ids.every((id) => {
        const shot = findShot(state.project, id);
        return !shot || clampSpeed(shot.speed) === nextSpeed;
      });
      if (unchanged) return state;
      const next = mutateProject(
        state,
        (p) => {
          for (const id of ids) {
            const shot = findShot(p, id);
            if (shot) applyShotSpeed(shot, nextSpeed);
          }
        },
        ids.join() + "speed",
        ids.length > 1 ? "批量变速" : "调整变速",
      );
      const assembled = assembleEpisode(next.project ?? state.project);
      const current =
        assembled.find((shot) => shot.shot_id === state.selectedShotId) ?? assembled[0];
      const playheadUs = current
        ? Math.min(
            current.timeline_start_us + current.duration_us - 1,
            Math.max(current.timeline_start_us, state.playheadUs),
          )
        : 0;
      return { ...next, playheadUs, isPlaying: false };
    }),

  moveShot: (shotId, direction) =>
    set((state) => {
      const selected =
        state.selectedShotIds.includes(shotId) && state.selectedShotIds.length > 1
          ? state.selectedShotIds
          : [shotId];
      if (selected.length > 1) {
        let moved = false;
        const next = mutateProject(
          state,
          (p) => {
            moved = moveSelectedShots(p, selected, direction);
          },
          undefined,
          "批量重排",
        );
        if (!moved) return state;
        return { ...next, ...restoreSelection(next.project!, shotId, selected) };
      }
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
      }, undefined, "重排镜头");
      return { ...next, ...restoreSelection(next.project!, shotId) };
    }),

  moveSelected: (direction) => {
    const state = get();
    const id = state.selectedShotId;
    if (id) get().moveShot(id, direction);
  },

  putReview: (shotId, mark) =>
    set((state) =>
      mutateProject(state, (p) => {
        const shot = findShot(p, shotId);
        if (!shot) return;
        const marks = (shot.review_marks ??= []);
        const index = marks.findIndex((m) => m.id === mark.id);
        if (index < 0) marks.push(mark);
        else marks[index] = mark;
      }, undefined, "修改批注"),
    ),

  deleteReview: (shotId, id) =>
    set((state) =>
      mutateProject(state, (p) => {
        const shot = findShot(p, shotId);
        if (shot) shot.review_marks = shot.review_marks?.filter((m) => m.id !== id);
      }, undefined, "删除批注"),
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
        patch.dialogue_text !== undefined || patch.subtitle_enabled !== undefined
          ? "修改字幕"
          : "修改镜头",
      ),
    ),

  replaceEpisodeScenes: (scenes) =>
    set((state) => {
      const next = mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.scenes = scenes;
      }, undefined, "导入分镜");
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
      }, undefined, "导入素材"),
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
          }, undefined, "切换版本");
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
        patch.trim_in_us !== undefined || patch.trim_out_us !== undefined ? "裁剪镜头" : "调整版本",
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
      }, undefined, "删除版本"),
    ),

  relinkAsset: (id, replacement) =>
    set((state) =>
      mutateProject(state, (p) => {
        const index = p.assets.findIndex((a) => a.id === id);
        if (index >= 0) p.assets[index] = { ...replacement, id };
      }, undefined, "重新指定素材"),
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
      }, undefined, "添加配乐"),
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
        "调整配乐",
      ),
    ),

  deleteBgm: (bgmId) =>
    set((state) =>
      mutateProject(state, (p) => {
        const ep = getActiveEp(p);
        if (!ep) return;
        ep.bgm_clips = ep.bgm_clips.filter((b) => b.id !== bgmId);
      }, undefined, "删除配乐"),
    ),
}));
