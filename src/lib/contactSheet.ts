import type { AssembledShot, Project } from "../types/vedia";
import { safeStem } from "./browserFiles";
import { stillClock, stillProblem, planStills, type StillPlan } from "./still";
import { markedBounds, episodeLength, type Marks } from "./transport";

export type SheetScope = "episode" | "selection" | "marks";
export type Sampling = "start" | "middle" | "end";
export const pageLimit = 16;
export const gridCapacity = (columns: number) => (columns ? 4 * columns : pageLimit);
export const pageCount = (size: number, columns: number) => Math.ceil(size / gridCapacity(columns));

export type SheetCell = {
  shot: AssembledShot;
  number: number;
  start: number;
  end: number;
};

export function sheetRanges(shots: AssembledShot[], selected: string[], marks: Marks) {
  const ids = new Set(selected);
  const bounds = markedBounds(marks, episodeLength(shots));
  const episode = shots.map((shot, i) => ({
    shot,
    number: i + 1,
    start: shot.timeline_start_us,
    end: shot.timeline_start_us + shot.duration_us,
  }));
  return {
    episode,
    selection: episode.filter((c) => ids.has(c.shot.shot_id)),
    marks: bounds
      ? episode.flatMap((c) => {
          const start = Math.max(bounds.startUs, c.start);
          const end = Math.min(bounds.endUs, c.end);
          return start < end ? [{ ...c, start, end }] : [];
        })
      : [],
  };
}

export class SheetFault extends Error {
  constructor(
    reason: string,
    readonly cell?: SheetCell,
  ) {
    super(
      cell
        ? "第 " + cell.number + " 镜「" + (cell.shot.title.trim() || "未命名镜头") + "」" + reason
        : reason,
    );
  }
}

// Select the centre output frame, not the average of two rounded source
// positions. Keep the requested microsecond inside the original shot so a
// cut between frame boundaries cannot transfer the request to its neighbour.
export function samplePosition(
  cell: SheetCell,
  sample: Sampling,
  clock: ReturnType<typeof stillClock>,
) {
  const first = clock.at(cell.start);
  const last = clock.at(cell.end) - 1;
  if (last < first) throw new SheetFault("在此范围内不足一帧。", cell);
  const index = sample === "start" ? first : sample === "end" ? last : Math.ceil((first + last) / 2);
  return Math.max(cell.start, Math.min(cell.end - 1, clock.time(index)));
}

export function sheetGrid(width: number, height: number, count: number, preferred: number) {
  if (!Number.isInteger(count) || count < 1 || count > pageLimit)
    throw new SheetFault("每张分镜图可放 1 至 16 镜。");
  const columns = Math.min(count, preferred || Math.ceil(Math.sqrt(count)));
  if (
    !Number.isInteger(preferred) ||
    preferred < 0 ||
    preferred > 4 ||
    count > gridCapacity(preferred) ||
    columns < 1 ||
    columns > 4 ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  )
    throw new SheetFault("无法按当前画幅排版。");
  const rows = Math.ceil(count / columns);
  const scale = Math.min(1, 3840 / (width * columns), 3840 / (height * rows));
  const cellWidth = Math.max(1, Math.round(width * scale));
  const cellHeight = Math.max(1, Math.round(height * scale));
  return {
    columns,
    rows,
    cellWidth,
    cellHeight,
    width: columns * cellWidth,
    height: rows * cellHeight,
  };
}

export interface SheetPlan {
  project: Project;
  grid: ReturnType<typeof sheetGrid>;
  cells: SheetCell[];
  frames: StillPlan[];
  positionsUs: number[];
  page: number;
  pages: number;
}

export function planSheet(
  project: Project,
  range: SheetCell[],
  page: number,
  columns: number,
  sample: Sampling,
): SheetPlan {
  const pages = pageCount(range.length, columns);
  if (!Number.isInteger(page) || page < 0 || page >= pages)
    throw new SheetFault("这个范围内没有镜头。");
  const pageSize = gridCapacity(columns);
  const cells = range.slice(page * pageSize, (page + 1) * pageSize);
  const { width, height, fps } = project.settings;
  const grid = sheetGrid(width, height, cells.length, columns);
  const clock = stillClock(fps);
  const positionsUs = cells.map((cell) => {
    if (!cell.shot.picture_take || !cell.shot.picture_asset)
      throw new SheetFault("还没有选用画面。", cell);
    if (stillProblem(cell.shot)) throw new SheetFault("缺少原片，请在素材管理中重新连接。", cell);
    return samplePosition(cell, sample, clock);
  });
  const frames = planStills(project, positionsUs, { width: grid.cellWidth, height: grid.cellHeight });
  return { project, grid, cells, frames, positionsUs, page, pages };
}

export function sheetName(plan: SheetPlan, titled: boolean) {
  const page = plan.pages > 1 ? "-" + String(plan.page + 1).padStart(2, "0") : "";
  return safeStem(plan.project.name) + (titled ? "-分镜图" : "-分镜图-纯画面") + page + ".png";
}
