import { expect, test } from "@playwright/test";
import {
  LOCAL_PROVIDER_ID,
  RESERVED_PROVIDER_NOTE,
  enabledMediaProviders,
  isLocalImport,
  listMediaProviders,
  originOf,
  stampLocalAsset,
  stampLocalTake,
} from "../src/lib/mediaProvider";
import { blankProject } from "../src/store/useWorkbenchStore";
import { validateProject } from "../src/lib/projectValidation";
import type { Asset, Take } from "../src/types/vedia";

test("默认只启用本地导入，预留平台保持只读且不含密钥字段", () => {
  const providers = listMediaProviders();
  expect(enabledMediaProviders().map((item) => item.id)).toEqual([LOCAL_PROVIDER_ID]);
  expect(providers.filter((item) => item.reserved).every((item) => !item.enabled)).toBe(true);
  expect(providers.some((item) => item.describe().includes(RESERVED_PROVIDER_NOTE))).toBe(true);
  expect(JSON.stringify(providers)).not.toMatch(/api[_-]?key|token|secret/i);
});

test("缺少来源的旧素材视为本地导入，写入来源后工程仍保持 v2 兼容", () => {
  const project = blankProject();
  const asset: Asset = {
    id: "local-1",
    source_path: "/tmp/local.mp4",
    file_name: "local.mp4",
    kind: "video",
    duration_us: 2_000_000,
    width: 1080,
    height: 1920,
    has_audio: true,
    thumbnail_path: null,
  };
  expect(originOf(asset).provider).toBe("local");
  expect(isLocalImport(asset)).toBe(true);
  const stamped = stampLocalAsset(asset);
  const take: Take = stampLocalTake(
    {
      id: "take-1",
      asset_id: stamped.id,
      label: "v1",
      trim_in_us: 0,
      trim_out_us: stamped.duration_us,
      volume: 1,
      rating: "normal",
      note: "",
      created_at: "2026-01-01T00:00:00Z",
    },
    stamped,
  );
  project.assets.push(stamped);
  project.episodes[0].scenes[0].shots[0].picture_takes = [take];
  project.episodes[0].scenes[0].shots[0].active_picture_id = take.id;
  validateProject(project);
  expect(project.assets[0].origin?.provider).toBe("local");
  expect(take.origin?.provider).toBe("local");
});
