import type { AssembledShot, Project, Scene, Shot } from "../types/vedia";
import { uid } from "./time";

export function selectedShot(project: Project, id: string | null): Shot | undefined {
  if (!id) return;
  const episode =
    project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  for (const scene of episode?.scenes ?? []) {
    const shot = scene.shots.find((s) => s.id === id);
    if (shot) return shot;
  }
}

export interface ShotSelection {
  selectedShotId: string | null;
  selectedShotIds: string[];
  selectionAnchorId: string | null;
}

export interface SelectionModifiers {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export function singleShot(id: string | null): ShotSelection {
  return { selectedShotId: id, selectedShotIds: id ? [id] : [], selectionAnchorId: id };
}

// Order the selection along the timeline, even when it was made by dragging
// left or choosing discontiguous rows in a filtered view.
export function orderedSelection(
  rows: AssembledShot[],
  ids: string[],
  primary?: string | null,
  anchor?: string | null,
): ShotSelection {
  const include = new Set(ids);
  const selectedShotIds = rows.filter((row) => include.has(row.shot_id)).map((row) => row.shot_id);
  const selectedShotId =
    primary && selectedShotIds.includes(primary) ? primary : (selectedShotIds[0] ?? null);
  const selectionAnchorId = anchor && selectedShotIds.includes(anchor) ? anchor : selectedShotId;
  return { selectedShotId, selectedShotIds, selectionAnchorId };
}

export function selectWithModifiers(
  rows: AssembledShot[],
  current: ShotSelection,
  id: string,
  mods: SelectionModifiers,
): ShotSelection | null {
  const index = rows.findIndex((row) => row.shot_id === id);
  if (index < 0) return null;
  const anchor = rows.findIndex((row) => row.shot_id === current.selectionAnchorId);
  const toggle = !!(mods.ctrlKey || mods.metaKey);
  if (mods.shiftKey && anchor >= 0) {
    const range = rows
      .slice(Math.min(index, anchor), Math.max(index, anchor) + 1)
      .map((row) => row.shot_id);
    return orderedSelection(
      rows,
      toggle ? [...current.selectedShotIds, ...range] : range,
      id,
      current.selectionAnchorId,
    );
  }
  if (!toggle) return singleShot(id);
  const ids = new Set(current.selectedShotIds);
  if (!ids.delete(id)) {
    ids.add(id);
    return orderedSelection(rows, [...ids], id);
  }
  if (!ids.size) return singleShot(id);
  let primary = current.selectedShotId;
  if (primary === id) {
    // Favor the previous selected shot when the clicked row is removed.
    primary =
      rows
        .slice(0, index)
        .reverse()
        .find((row) => ids.has(row.shot_id))?.shot_id ?? null;
  }
  return orderedSelection(rows, [...ids], primary);
}

function renumber(scene: Scene, shots: Shot[]): Scene {
  if (shots.length === scene.shots.length && shots.every((shot, i) => shot === scene.shots[i]))
    return scene;
  return { ...scene, shots: shots.map((s, i) => (s.number === i + 1 ? s : { ...s, number: i + 1 })) };
}

export type ShotOperation =
  | { kind: "move"; target: string; side: "before" | "after" }
  | { kind: "duplicate" }
  | { kind: "delete" };

function copyShot(shot: Shot) {
  const copy = structuredClone(shot);
  copy.id = uid();
  copy.title += " · 副本";
  copy.review_marks = [];
  for (const slot of ["picture", "voice"] as const) {
    const active = slot === "picture" ? "active_picture_id" : "active_voice_id";
    for (const take of copy[slot === "picture" ? "picture_takes" : "voice_takes"]) {
      const next = uid();
      if (copy[active] === take.id) copy[active] = next;
      take.id = next;
    }
  }
  return copy;
}

// Resolve the whole edit against one immutable version. If any ID vanished
// while the pointer was down, no part of the group should move or be lost.
export function arrangeShots(scenes: Scene[], ids: string[], operation: ShotOperation) {
  const selected = new Set(ids);
  if (!selected.size || selected.size !== ids.length) return null;
  const ordered = scenes.flatMap((s) => s.shots.filter((shot) => selected.has(shot.id)));
  if (ordered.length !== selected.size || new Set(ordered.map((s) => s.id)).size !== ordered.length)
    return null;
  const copies = new Map<string, string>();
  let inserted = 0;
  if (operation.kind === "move" && selected.has(operation.target)) return null;
  const result = scenes.map((scene) => {
    const shots: Shot[] = [];
    if (operation.kind === "duplicate") {
      const cloned: Shot[] = [];
      let end = 0;
      for (const shot of scene.shots) {
        shots.push(shot);
        if (!selected.has(shot.id)) continue;
        const copy = copyShot(shot);
        copies.set(shot.id, copy.id);
        cloned.push(copy);
        end = shots.length;
      }
      shots.splice(end, 0, ...cloned);
    } else {
      for (const shot of scene.shots) {
        if (selected.has(shot.id)) continue;
        if (operation.kind === "move" && shot.id === operation.target) {
          inserted++;
          if (operation.side === "before") shots.push(...ordered, shot);
          else shots.push(shot, ...ordered);
        } else shots.push(shot);
      }
    }
    return renumber(scene, shots);
  });
  if (operation.kind === "move" && inserted !== 1) return null;
  if (result.every((s, i) => s === scenes[i])) return null;
  return { scenes: result, copies };
}
