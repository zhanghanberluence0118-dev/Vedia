import { uid } from "./time";
import { basename, filenameSort, sameMedia, validMedia } from "./mediaManager";
import type { Asset, Project, Take } from "../types/vedia";

export interface ShotFolder {
  name: string;
  paths: string[];
  shotId: string;
  reason: string;
  enabled: boolean;
  excluded: string[];
}
export interface FolderScan {
  groups: Record<string, string[]>;
  loose: number;
}
export interface ShotAsset {
  shotId: string;
  asset: Asset;
  slot: "picture" | "voice";
  reused: boolean;
}

export const destinations = (project: Project) =>
  project.episodes
    .find((e) => e.id === project.active_episode_id)
    ?.scenes.flatMap((scene) =>
      scene.shots.map((shot) => ({
        id: shot.id,
        scene: scene.number,
        number: shot.number,
        title: shot.title,
        label: "S" + scene.number + "-" + shot.number + " · " + scene.title + " · " + shot.title,
      })),
    ) ?? [];

const normal = (s: string) => s.normalize("NFC").trim();
const key = (scene: number, shot: number) => scene + "/" + shot;

export function suggestFolders(project: Project, scan: FolderScan): ShotFolder[] {
  const titles = new Map<string, string[]>();
  const codes = new Map<string, string[]>();
  for (const dest of destinations(project)) {
    for (const [map, lookup] of [
      [titles, normal(dest.title)],
      [codes, key(dest.scene, dest.number)],
    ] as const) {
      const ids = map.get(lookup) ?? [];
      ids.push(dest.id);
      map.set(lookup, ids);
    }
  }
  return Object.entries(scan.groups)
    .sort(([a], [b]) => filenameSort.compare(a, b))
    .map(([name, files]) => {
      const value = normal(name);
      const code = /^(?:S(?:C)?)?(\d{1,6})[-_ ](?:SH?)?(\d{1,6})$/i.exec(value);
      const byTitle = titles.get(value) ?? [];
      const byCode = code ? (codes.get(key(+code[1], +code[2])) ?? []) : [];
      const choices = [...new Set([...byCode, ...byTitle])];
      const shotId = choices.length === 1 ? choices[0] : "";
      const reason =
        choices.length > 1
          ? "匹配到多个镜头"
          : !shotId
            ? "需指定镜头"
            : byCode.length
              ? "场号与镜号一致"
              : "镜头标题一致";
      return {
        name,
        paths: [...new Set(files)].sort(filenameSort.compare),
        shotId,
        reason,
        enabled: false,
        excluded: [],
      };
    });
}

export function slotOf(path: string) {
  if (/\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i.test(path)) return "voice";
  if (/\.(mp4|mov|mkv|webm|m4v|avi|png|jpe?g|webp|bmp)$/i.test(path)) return "picture";
  throw Error("不支持的文件 · " + basename(path));
}

export const included = (row: ShotFolder) => row.paths.filter((p) => !row.excluded.includes(p));

export function conflicts(rows: ShotFolder[]) {
  const seen = new Set<string>();
  const repeats = new Set<string>();
  for (const row of rows)
    if (row.enabled && row.shotId) {
      if (seen.has(row.shotId)) repeats.add(row.shotId);
      seen.add(row.shotId);
    }
  return repeats;
}

export function importList(project: Project, rows: ShotFolder[]) {
  if (conflicts(rows).size) throw Error("多个目录指向同一镜头，请调整映射。");
  const episode = project.episodes.find((e) => e.id === project.active_episode_id);
  const shots = new Map(
    episode?.scenes.flatMap((s) => s.shots.map((shot) => [shot.id, shot] as const)),
  );
  const existing = new Map(project.assets.map((a) => [a.id, a.source_path]));
  const jobs: { path: string; shotId: string; slot: "picture" | "voice" }[] = [];
  let skipped = 0;
  for (const row of rows.filter((r) => r.enabled)) {
    const shot = shots.get(row.shotId);
    if (!shot) throw Error("请为目录指定镜头 · " + row.name);
    const used = new Set(
      [...shot.picture_takes, ...shot.voice_takes].map((t) => existing.get(t.asset_id)),
    );
    const paths = included(row);
    if (!paths.length) throw Error("请至少选择一个文件 · " + row.name);
    for (const path of paths) {
      if (used.has(path)) {
        skipped++;
        continue;
      }
      used.add(path);
      jobs.push({ path, shotId: shot.id, slot: slotOf(path) });
    }
  }
  if (!jobs.length)
    throw Error(skipped ? "所选素材已全部存在于目标镜头，无需重复导入。" : "请先选择目录和目标镜头。");
  return { jobs, skipped };
}

export function prepareImports(
  project: Project,
  jobs: ReturnType<typeof importList>["jobs"],
  assets: Asset[],
): ShotAsset[] {
  const byPath = new Map(project.assets.map((a) => [a.source_path, a]));
  const knownIds = new Set(project.assets.map((a) => a.id));
  if (jobs.length !== assets.length) throw Error("读取到的文件数量不一致，请重新预检。");
  return jobs.map(({ path, shotId, slot }, i) => {
    const asset = assets[i];
    if (
      !validMedia(asset) ||
      asset.source_path !== path ||
      asset.file_name !== basename(path) ||
      (slot === "voice") !== (asset.kind === "audio") ||
      /\.(png|jpe?g|webp|bmp)$/i.test(path) !== (asset.kind === "image")
    ) {
      throw Error("文件参数与预期类型不符 · " + basename(path));
    }
    const existing = byPath.get(path);
    if (existing && !sameMedia(existing, asset))
      throw Error("原素材参数已变化，请先重连 · " + basename(path));
    if (!existing && knownIds.has(asset.id)) throw Error("素材编号冲突，请重试 · " + basename(path));
    knownIds.add(asset.id);
    byPath.set(path, existing ?? asset);
    return { asset: existing ?? asset, shotId, slot, reused: !!existing };
  });
}

// Only numbered labels participate. A custom title such as “A93” must
// not jump the next v-number forward or turn it into NaN/Infinity.
export function lastTakeNumber(takes: readonly Take[]) {
  let last = 0;
  for (const take of takes) {
    const value = Number(/^v(\d+)$/i.exec(take.label)?.[1]);
    if (Number.isSafeInteger(value) && value > last && value < Number.MAX_SAFE_INTEGER - 1_000_000)
      last = value;
  }
  return last;
}

// One store mutation for all selections. A newly filled empty slot starts
// on the first naturally sorted take, and existing choices remain intact.
export function addImports(project: Project, batch: ShotAsset[]) {
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const shots = new Map(ep?.scenes.flatMap((sc) => sc.shots.map((s) => [s.id, s] as const)));
  const ids = new Set(project.assets.map((a) => a.id));
  const next = new Map<Take[], number>();
  const created_at = new Date().toISOString();
  for (const { shotId, asset, slot } of batch) {
    const shot = shots.get(shotId);
    if (!shot) throw Error("目标镜头已移除");
    if (!ids.has(asset.id)) {
      project.assets.push(asset);
      ids.add(asset.id);
    }
    const list = slot === "picture" ? shot.picture_takes : shot.voice_takes;
    const version = next.get(list) ?? lastTakeNumber(list) + 1;
    next.set(list, version + 1);
    const take: Take = {
      id: uid(),
      asset_id: asset.id,
      label: "v" + version,
      trim_in_us: 0,
      trim_out_us: asset.duration_us,
      volume: 1,
      rating: "normal",
      note: "",
      created_at,
    };
    if (!list.length) {
      if (slot === "picture") shot.active_picture_id = take.id;
      else shot.active_voice_id = take.id;
    }
    list.push(take);
  }
}
