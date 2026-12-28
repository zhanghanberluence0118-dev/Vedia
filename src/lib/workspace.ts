const RECENT_KEY = "vedia-recent-projects";
const UI_KEY = "vedia-ui-state";
const RECENT_LIMIT = 8;

export interface RecentProject {
  path: string;
  name: string;
  openedAt: number;
}

export interface UiMemory {
  timelineZoom: number;
  reviewOpen: boolean;
}

export function readRecentProjects(): RecentProject[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list = raw ? (JSON.parse(raw) as RecentProject[]) : [];
    return Array.isArray(list) ? list.filter((item) => item?.path).slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function rememberProject(path: string, name: string) {
  const next = [
    { path, name: name || "未命名工程", openedAt: Date.now() },
    ...readRecentProjects().filter((item) => item.path !== path),
  ].slice(0, RECENT_LIMIT);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
}

export function forgetProject(path: string) {
  localStorage.setItem(
    RECENT_KEY,
    JSON.stringify(readRecentProjects().filter((item) => item.path !== path)),
  );
}

export function readUiMemory(): UiMemory {
  try {
    const raw = localStorage.getItem(UI_KEY);
    const value = raw ? (JSON.parse(raw) as Partial<UiMemory>) : {};
    return {
      timelineZoom: Number(value.timelineZoom) || 72,
      reviewOpen: Boolean(value.reviewOpen),
    };
  } catch {
    return { timelineZoom: 72, reviewOpen: false };
  }
}

export function writeUiMemory(patch: Partial<UiMemory>) {
  const next = { ...readUiMemory(), ...patch };
  localStorage.setItem(UI_KEY, JSON.stringify(next));
}
