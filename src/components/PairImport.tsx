import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { errorMessage, isTauriEnv, probePaths } from "../lib/api";
import { importBrowserFiles } from "../lib/browserMedia";
import { pairMediaFiles, pairingKey, shotNumberFromKey } from "../lib/pairing";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset } from "../types/vedia";
import { action, MediaPanel, primary, type MediaPanelProps } from "./MediaPanel";

async function pickMixedMedia(): Promise<Asset[]> {
  if (!isTauriEnv()) {
    const files = await new Promise<File[]>((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "video/*,audio/*,image/*";
      input.onchange = () => resolve([...(input.files ?? [])]);
      input.oncancel = () => resolve([]);
      input.click();
    });
    if (!files.length) return [];
    const pictures = files.filter((file) => !file.type.startsWith("audio/") && !/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(file.name));
    const voices = files.filter((file) => !pictures.includes(file));
    const assets: Asset[] = [];
    if (pictures.length) assets.push(...(await importBrowserFiles(pictures)));
    if (voices.length) assets.push(...(await importBrowserFiles(voices)));
    return assets;
  }
  const selected = await open({
    title: "选择要按文件名配对的画面和配音",
    multiple: true,
    filters: [
      {
        name: "画面与声音",
        extensions: ["mp4", "mov", "mkv", "webm", "m4v", "png", "jpg", "jpeg", "webp", "mp3", "wav", "m4a", "aac", "flac", "ogg"],
      },
    ],
  });
  if (!selected) return [];
  return probePaths(Array.isArray(selected) ? selected : [selected]);
}

function episodeShots() {
  const project = useWorkbenchStore.getState().project;
  const episode = project.episodes.find((item) => item.id === project.active_episode_id);
  return episode?.scenes.flatMap((scene) => scene.shots.map((shot) => ({ scene, shot }))) ?? [];
}

export function PairImport(props: MediaPanelProps) {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pairing = pairMediaFiles(assets);

  async function choose() {
    setBusy(true);
    setError("");
    try {
      setAssets(await pickMixedMedia());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function apply() {
    const store = useWorkbenchStore.getState();
    const episode = store.project.episodes.find((item) => item.id === store.project.active_episode_id);
    if (!episode) return;
    if (!episode.scenes.length) store.addScene();
    const sceneId = useWorkbenchStore.getState().project.episodes.find((item) => item.id === episode.id)?.scenes[0]?.id;
    if (!sceneId) return;

    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const batch: { shotId: string; asset: Asset; slot: "picture" | "voice"; reused: boolean }[] = [];

    const ensureShot = (key: string) => {
      const number = shotNumberFromKey(key);
      const existing = episodeShots().find(({ shot }) => number != null && shot.number === number);
      if (existing) return existing.shot.id;
      useWorkbenchStore.getState().addShot(sceneId);
      return useWorkbenchStore.getState().selectedShotId!;
    };

    for (const pair of pairing.pairs) {
      const shotId = ensureShot(pair.key);
      if (pair.picture) batch.push({ shotId, asset: byId.get(pair.picture.id)!, slot: "picture", reused: false });
      if (pair.voice) batch.push({ shotId, asset: byId.get(pair.voice.id)!, slot: "voice", reused: false });
      for (const extra of pair.extraPictures)
        batch.push({ shotId, asset: byId.get(extra.id)!, slot: "picture", reused: false });
      for (const extra of pair.extraVoices)
        batch.push({ shotId, asset: byId.get(extra.id)!, slot: "voice", reused: false });
    }
    for (const picture of pairing.unpairedPictures) {
      const shotId = ensureShot(pairingKey(picture.file_name));
      batch.push({ shotId, asset: byId.get(picture.id)!, slot: "picture", reused: false });
    }
    for (const voice of pairing.unpairedVoices) {
      const shotId = ensureShot(pairingKey(voice.file_name));
      batch.push({ shotId, asset: byId.get(voice.id)!, slot: "voice", reused: false });
    }
    if (batch.length) useWorkbenchStore.getState().importShotAssets(batch);
    if (pairing.music.length)
      useWorkbenchStore.getState().addBgmAssets(pairing.music.map((item) => byId.get(item.id)!));
    props.close();
  }

  return (
    <MediaPanel {...props} title="音画配对导入" description="按文件名把同一镜的画面和配音配到一起。">
      <div className="pair-import">
        <p>支持 S01_01、EP01-02、镜头 3 等常见短剧文件名。配乐文件会进入本集配乐轨。</p>
        <button className={action} disabled={busy} onClick={() => void choose()}>
          选择画面和配音
        </button>
        {error && <p role="alert">{error}</p>}
        {!!assets.length && (
          <ul>
            {pairing.pairs.map((pair) => (
              <li key={pair.key}>
                {pair.key} · {pair.picture?.file_name} + {pair.voice?.file_name}
              </li>
            ))}
            {pairing.unpairedPictures.map((item) => (
              <li key={item.id}>未配对画面 · {item.file_name}</li>
            ))}
            {pairing.unpairedVoices.map((item) => (
              <li key={item.id}>未配对配音 · {item.file_name}</li>
            ))}
            {pairing.music.map((item) => (
              <li key={item.id}>配乐 · {item.file_name}</li>
            ))}
          </ul>
        )}
      </div>
      <footer className="media-footer">
        <span>{assets.length ? "已读取 " + assets.length + " 个文件" : "尚未选择文件"}</span>
        <button className={primary} disabled={!assets.length || busy} onClick={apply}>
          导入配对结果
        </button>
      </footer>
    </MediaPanel>
  );
}
