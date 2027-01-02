import type { Asset, AssetKind } from "../types/vedia";

export type MediaRole = "picture" | "voice" | "music";

export interface PairableMedia {
  id: string;
  file_name: string;
  kind: AssetKind;
}

export interface PairRow<T extends PairableMedia = PairableMedia> {
  key: string;
  picture: T | null;
  voice: T | null;
  extraPictures: T[];
  extraVoices: T[];
}

export interface PairingResult<T extends PairableMedia = PairableMedia> {
  pairs: PairRow<T>[];
  unpairedPictures: T[];
  unpairedVoices: T[];
  music: T[];
}

const MUSIC_NAME = /(bgm|music|ost|score|soundtrack|配乐|背景音乐|背景乐)/i;

export function fileStem(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? fileName;
  return base.replace(/\.[^.]+$/, "");
}

export function classifyMediaRole(fileName: string, kind: AssetKind): MediaRole {
  if (kind === "audio") {
    return MUSIC_NAME.test(fileStem(fileName)) || MUSIC_NAME.test(fileName) ? "music" : "voice";
  }
  return "picture";
}

function pad2(value: string | number): string {
  return String(Number(value)).padStart(2, "0");
}

/** Canonical pairing key extracted from common short-drama filenames. */
export function pairingKey(fileName: string): string {
  const stem = fileStem(fileName)
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[()[\]【】]/g, "");

  let match = stem.match(/scene[_-]?(\d+)[_-]?shot[_-]?(\d+)/);
  if (match) return `scene${pad2(match[1])}-shot${pad2(match[2])}`;

  match = stem.match(/场[_-]?(\d+)[_-]?镜(?:头)?[_-]?(\d+)/);
  if (match) return `scene${pad2(match[1])}-shot${pad2(match[2])}`;

  match = stem.match(/(?:^|[^a-z0-9])(?:ep|e)[_-]?(\d+)[_-](\d+)/);
  if (match) return `ep${pad2(match[1])}-${pad2(match[2])}`;

  match = stem.match(/(?:^|[^a-z0-9])s(\d+)e(\d+)/);
  if (match) return `s${pad2(match[1])}e${pad2(match[2])}`;

  match = stem.match(/(?:^|[^a-z0-9])s(\d+)[_-](\d+)/);
  if (match) return `s${pad2(match[1])}-${pad2(match[2])}`;

  match = stem.match(/(?:shot|镜头|镜)[_-]?(\d+)/);
  if (match) return `n:${Number(match[1])}`;

  match = stem.match(/(?:^|[^0-9])(\d+)$/) ?? stem.match(/^(\d+)$/);
  if (match) return `n:${Number(match[1])}`;

  const numbers = [...stem.matchAll(/(\d+)/g)].map((item) => Number(item[1]));
  if (numbers.length) return `n:${numbers.join("-")}`;

  return `name:${stem}`;
}

function naturalKey(a: string, b: string): number {
  return a.localeCompare(b, "zh-CN", { numeric: true, sensitivity: "base" });
}

export function pairMediaFiles<T extends PairableMedia>(items: T[]): PairingResult<T> {
  const pictures: T[] = [];
  const voices: T[] = [];
  const music: T[] = [];

  for (const item of items) {
    const role = classifyMediaRole(item.file_name, item.kind);
    if (role === "music") music.push(item);
    else if (role === "voice") voices.push(item);
    else pictures.push(item);
  }

  const pictureGroups = groupByKey(pictures);
  const voiceGroups = groupByKey(voices);
  const keys = [...new Set([...pictureGroups.keys(), ...voiceGroups.keys()])].sort(naturalKey);

  const pairs: PairRow<T>[] = [];
  const unpairedPictures: T[] = [];
  const unpairedVoices: T[] = [];

  for (const key of keys) {
    const pics = pictureGroups.get(key) ?? [];
    const vos = voiceGroups.get(key) ?? [];
    if (pics.length && vos.length) {
      pairs.push({
        key,
        picture: pics[0],
        voice: vos[0],
        extraPictures: pics.slice(1),
        extraVoices: vos.slice(1),
      });
    } else {
      unpairedPictures.push(...pics);
      unpairedVoices.push(...vos);
    }
  }

  return { pairs, unpairedPictures, unpairedVoices, music };
}

function groupByKey<T extends PairableMedia>(items: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = pairingKey(item.file_name);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return groups;
}

export function assetsToPairable(assets: Asset[]): PairableMedia[] {
  return assets.map((asset) => ({
    id: asset.id,
    file_name: asset.file_name,
    kind: asset.kind,
  }));
}

export function shotNumberFromKey(key: string): number | undefined {
  const shot = key.match(/shot(\d+)$/) ?? key.match(/^n:(\d+)$/) ?? key.match(/e(\d+)$/) ?? key.match(/-(\d+)$/);
  return shot ? Number(shot[1]) : undefined;
}
