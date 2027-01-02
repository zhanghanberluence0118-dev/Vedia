import { uid } from "./time";
import { basename, filenameSort, sameMedia, validMedia } from "./mediaManager";
import { stampLocalAsset, stampLocalTake } from "./mediaProvider";
import type { Asset, Project, Take } from "../types/vedia";

export interface ShotFolder {
  name: string;
  paths: string[];
  shotId: string;
  reason: string;
  enabled: boolean;
  excluded: string[];
  candidates?: string[];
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

export function destinations(project: Project) {
  let index = 0;
  return (
    project.episodes
      .find((e) => e.id === project.active_episode_id)
      ?.scenes.flatMap((scene) =>
        scene.shots.map((shot) => ({
          id: shot.id,
          index: ++index,
          scene: scene.number,
          number: shot.number,
          title: shot.title,
          sceneTitle: scene.title,
          code:
            "S" + String(scene.number).padStart(2, "0") + "-" + String(shot.number).padStart(2, "0"),
          description: shot.dialogue_text?.trim() || shot.picture_description?.trim() || "",
          label: "S" + scene.number + "-" + shot.number + " · " + scene.title + " · " + shot.title,
        })),
      ) ?? []
  );
}

export type Destination = ReturnType<typeof destinations>[number];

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
      // Accept full-width digits and the common scene / shot separator.
      // Free-form suffixes may refer to a different take, so never guess.
      const folded = value.normalize("NFKC");
      const code =
        /^(?:SC?)?(\d{1,6})[-_ ](?:SH?)?(\d{1,6})$/i.exec(folded) ??
        /^第?\s*(\d{1,6})\s*场\s*第?\s*(\d{1,6})\s*镜$/.exec(folded);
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
      const paths = [...new Set(files)].sort(filenameSort.compare);
      for (const path of paths) slotOf(path);
      return {
        name,
        paths,
        shotId,
        reason,
        candidates: choices,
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

export function included(row: ShotFolder) {
  if (!row.excluded.length) return row.paths;
  const skip = new Set(row.excluded);
  return row.paths.filter((path) => !skip.has(path));
}

export function relativeFile(path: string, root: string, folder = "") {
  const normalize = (value: string) => value.replaceAll("\\", "/");
  const prefix = normalize(root).replace(/\/+$/, "") + "/" + (folder ? folder + "/" : "");
  const full = normalize(path);
  return full.startsWith(prefix) ? full.slice(prefix.length) : basename(path);
}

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

export function inspectFolders(project: Project, rows: ShotFolder[]) {
  const repeated = conflicts(rows);
  const episode = project.episodes.find((e) => e.id === project.active_episode_id);
  const existing = new Map(project.assets.map((a) => [a.id, a.source_path]));
  const used = new Map(
    episode?.scenes.flatMap((s) =>
      s.shots.map(
        (shot) =>
          [
            shot.id,
            new Set([...shot.picture_takes, ...shot.voice_takes].map((t) => existing.get(t.asset_id))),
          ] as const,
      ),
    ),
  );
  const problems = new Map<string, string>();
  const duplicates = new Set<string>();
  const jobs: { path: string; shotId: string; slot: "picture" | "voice" }[] = [];
  let skipped = 0;
  for (const row of rows) {
    const prior = used.get(row.shotId);
    if (!prior) problems.set(row.name, row.candidates?.length ? "匹配到多个镜头" : "需指定镜头");
    else if (row.enabled && repeated.has(row.shotId)) problems.set(row.name, "多个目录指向同一镜头");
    const duplicate = prior && row.paths.every((p) => prior.has(p));
    if (duplicate) duplicates.add(row.name);
    if (!row.enabled || !prior) continue;
    const paths = included(row);
    if (!paths.length && !problems.has(row.name)) problems.set(row.name, "请至少选择一个文件");
    const seen = new Set<string>();
    for (const path of paths) {
      if (prior.has(path) || seen.has(path)) {
        skipped++;
        continue;
      }
      seen.add(path);
      jobs.push({ path, shotId: row.shotId, slot: slotOf(path) });
    }
  }
  return { jobs, skipped, problems, repeated, duplicates, used };
}

export function importList(project: Project, rows: ShotFolder[]) {
  const { jobs, skipped, problems } = inspectFolders(project, rows);
  const invalid = rows.find((row) => row.enabled && problems.has(row.name));
  if (invalid) throw Error(problems.get(invalid.name) + " · " + invalid.name);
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
  if (!Array.isArray(assets) || jobs.length !== assets.length)
    throw Error("读取到的文件数量不一致，请重新预检。");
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
    if (!existing) knownIds.add(asset.id);
    byPath.set(path, existing ?? asset);
    return { asset: existing ?? asset, shotId, slot, reused: !!existing };
  });
}

export function verifyImports(batch: ShotAsset[], fresh: Asset[]) {
  if (!Array.isArray(fresh) || fresh.length !== batch.length)
    throw Error("核对结果数量不一致，请重新预检。");
  for (const [i, { asset }] of batch.entries()) {
    const current = fresh[i];
    if (
      !validMedia(current) ||
      current.file_name !== basename(asset.source_path) ||
      !sameMedia(asset, current)
    )
      throw Error("素材参数已变化，整批未修改。请重新预检 · " + asset.file_name);
  }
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

function nextLabel(key: string, takes: Take[], next: Map<string, number>) {
  const version = next.get(key) ?? lastTakeNumber(takes) + 1;
  next.set(key, version + 1);
  return "v" + version;
}

// Share numbering with the commit path. The first file fills an empty slot,
// existing takes (including a deliberate empty selection) keep their state.
export function previewImports(project: Project, batch: ShotAsset[]) {
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const shots = new Map(ep?.scenes.flatMap((s) => s.shots.map((shot) => [shot.id, shot] as const)));
  const next = new Map<string, number>();
  const selection = new Map<string, string>();
  return batch.map((job) => {
    const shot = shots.get(job.shotId);
    if (!shot) throw Error("目标镜头已移除");
    const picture = job.slot === "picture";
    const takes = picture ? shot.picture_takes : shot.voice_takes;
    const key = job.slot + ":" + shot.id;
    const automatic = !takes.length && !next.has(key);
    const label = nextLabel(key, takes, next);
    if (!selection.has(key)) {
      const id = picture ? shot.active_picture_id : shot.active_voice_id;
      selection.set(key, automatic ? label : (takes.find((t) => t.id === id)?.label ?? ""));
    }
    return { ...job, label, automatic, selected: selection.get(key) };
  });
}

// One store mutation for all selections. A newly filled empty slot starts
// on the first naturally sorted take, and existing choices remain intact.
export function addImports(project: Project, batch: ShotAsset[]) {
  const ep = project.episodes.find((e) => e.id === project.active_episode_id);
  const shots = new Map(ep?.scenes.flatMap((sc) => sc.shots.map((s) => [s.id, s] as const)));
  const ids = new Set(project.assets.map((a) => a.id));
  const next = new Map<string, number>();
  const created_at = new Date().toISOString();
  for (const { shotId, asset, slot } of batch) {
    const shot = shots.get(shotId);
    if (!shot) throw Error("目标镜头已移除");
    const local = ids.has(asset.id) ? asset : stampLocalAsset(asset);
    if (!ids.has(local.id)) {
      project.assets.push(local);
      ids.add(local.id);
    }
    const list = slot === "picture" ? shot.picture_takes : shot.voice_takes;
    const take: Take = stampLocalTake(
      {
        id: uid(),
        asset_id: local.id,
        label: nextLabel(slot + ":" + shot.id, list, next),
        trim_in_us: 0,
        trim_out_us: local.duration_us,
        volume: 1,
        rating: "normal",
        note: "",
        created_at,
      },
      local,
    );
    if (!list.length) {
      if (slot === "picture") shot.active_picture_id = take.id;
      else shot.active_voice_id = take.id;
    }
    list.push(take);
  }
}
