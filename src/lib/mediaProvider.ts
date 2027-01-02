import type { Asset, MediaOrigin, Take } from "../types/vedia";

export const LOCAL_PROVIDER_ID = "local";
export const RESERVED_PROVIDER_NOTE = "预留扩展接口，当前仅使用本地素材导入";

export interface MediaProvider {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly reserved: boolean;
  describe(): string;
}

export const localProvider: MediaProvider = {
  id: LOCAL_PROVIDER_ID,
  name: "本地素材",
  enabled: true,
  reserved: false,
  describe: () => "从本机选择视频、图片或音频，不访问外部服务。",
};

/** Read-only placeholders. None of these providers can import or store keys. */
export const reservedProviders: readonly MediaProvider[] = [
  {
    id: "sora",
    name: "Sora",
    enabled: false,
    reserved: true,
    describe: () => RESERVED_PROVIDER_NOTE,
  },
  {
    id: "muse",
    name: "Muse",
    enabled: false,
    reserved: true,
    describe: () => RESERVED_PROVIDER_NOTE,
  },
  {
    id: "bytedance",
    name: "字节模型",
    enabled: false,
    reserved: true,
    describe: () => RESERVED_PROVIDER_NOTE,
  },
  {
    id: "google-workspace",
    name: "Google Workspace Workflow",
    enabled: false,
    reserved: true,
    describe: () => RESERVED_PROVIDER_NOTE,
  },
];

export function listMediaProviders(): MediaProvider[] {
  return [localProvider, ...reservedProviders];
}

export function enabledMediaProviders(): MediaProvider[] {
  return listMediaProviders().filter((provider) => provider.enabled);
}

export function mediaProvider(id: string | undefined): MediaProvider {
  return listMediaProviders().find((provider) => provider.id === id) ?? localProvider;
}

export function localOrigin(): MediaOrigin {
  return { provider: LOCAL_PROVIDER_ID };
}

export function originOf(value: { origin?: MediaOrigin } | null | undefined): MediaOrigin {
  const provider = value?.origin?.provider?.trim();
  return provider ? { provider } : localOrigin();
}

export function providerLabel(value: { origin?: MediaOrigin } | null | undefined) {
  const origin = originOf(value);
  const provider = mediaProvider(origin.provider);
  return provider.reserved || !provider.enabled ? LOCAL_PROVIDER_ID : provider.name;
}

export function stampLocalAsset(asset: Asset): Asset {
  return asset.origin?.provider ? asset : { ...asset, origin: localOrigin() };
}

export function stampLocalTake(take: Take, asset?: Asset | null): Take {
  if (take.origin?.provider) return take;
  return { ...take, origin: originOf(asset) };
}

export function isLocalImport(value: { origin?: MediaOrigin } | null | undefined) {
  return originOf(value).provider === LOCAL_PROVIDER_ID;
}
