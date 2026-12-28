import { useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, Files, X } from "lucide-react";
import { errorMessage, pickAndProbeMixed } from "../lib/api";
import { classifyMediaRole, pairMediaFiles, pairingKey, type PairRow } from "../lib/pairing";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset } from "../types/vedia";

interface DraftRow {
  key: string;
  pictureId: string;
  voiceId: string;
  title: string;
}

export function BatchImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [rows, setRows] = useState<DraftRow[]>([]);
  const [unpairedIds, setUnpairedIds] = useState<string[]>([]);
  const [musicIds, setMusicIds] = useState<string[]>([]);
  const [createShots, setCreateShots] = useState(true);
  const importAssets = useWorkbenchStore((s) => s.importAssets);
  const applyPairedShots = useWorkbenchStore((s) => s.applyPairedShots);
  const addBgmAssets = useWorkbenchStore((s) => s.addBgmAssets);
  const showToast = useWorkbenchStore((s) => s.showToast);
  const setBusy = useWorkbenchStore((s) => s.setBusy);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open) el.showModal();
    else if (el.open) el.close();
  }, [open]);

  const byId = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const pictures = assets.filter((asset) => classifyMediaRole(asset.file_name, asset.kind) === "picture");
  const voices = assets.filter((asset) => classifyMediaRole(asset.file_name, asset.kind) === "voice");

  function reset() {
    setAssets([]);
    setRows([]);
    setUnpairedIds([]);
    setMusicIds([]);
    setCreateShots(true);
  }

  function applyPairing(nextAssets: Asset[]) {
    const pairing = pairMediaFiles(nextAssets);
    setAssets(nextAssets);
    setRows(
      pairing.pairs.map((pair: PairRow<Asset>) => ({
        key: pair.key,
        pictureId: pair.picture?.id ?? "",
        voiceId: pair.voice?.id ?? "",
        title: pair.picture?.file_name.replace(/\.[^.]+$/, "") ?? pair.key,
      })),
    );
    setUnpairedIds([
      ...pairing.unpairedPictures.map((item) => item.id),
      ...pairing.unpairedVoices.map((item) => item.id),
    ]);
    setMusicIds(pairing.music.map((item) => item.id));
  }

  async function load(directory: boolean) {
    try {
      setBusy(directory ? "正在扫描文件夹…" : "正在读取所选素材…");
      const probed = await pickAndProbeMixed(directory);
      if (!probed.length) {
        showToast("info", "没有读到可用的画面、配音或配乐文件。");
        return;
      }
      applyPairing(probed);
    } catch (err) {
      showToast("error", errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  function assignUnpaired(id: string, target: "picture" | "voice" | "bin") {
    const asset = byId.get(id);
    if (!asset) return;
    if (target === "bin") {
      setUnpairedIds((list) => list.filter((item) => item !== id));
      return;
    }
    setRows((current) => {
      const key = pairingKey(asset.file_name);
      const existing = current.find((row) => row.key === key);
      if (existing) {
        return current.map((row) =>
          row.key === key
            ? {
                ...row,
                pictureId: target === "picture" ? id : row.pictureId,
                voiceId: target === "voice" ? id : row.voiceId,
              }
            : row,
        );
      }
      return [
        ...current,
        {
          key,
          pictureId: target === "picture" ? id : "",
          voiceId: target === "voice" ? id : "",
          title: asset.file_name.replace(/\.[^.]+$/, ""),
        },
      ];
    });
    setUnpairedIds((list) => list.filter((item) => item !== id));
  }

  function confirm() {
    if (!assets.length) return;
    importAssets(assets);
    if (createShots && rows.length) {
      applyPairedShots(
        rows
          .filter((row) => row.pictureId || row.voiceId)
          .map((row) => ({
            pictureId: row.pictureId || null,
            voiceId: row.voiceId || null,
            title: row.title,
          })),
      );
    }
    const music = musicIds.map((id) => byId.get(id)).filter((item): item is Asset => !!item);
    if (music.length) addBgmAssets(music);
    showToast(
      "success",
      `已入库 ${assets.length} 个素材${createShots ? `，并按配对建立 ${rows.length} 个镜头` : ""}`,
    );
    reset();
    onClose();
  }

  if (!open) return null;

  return (
    <dialog
      ref={dialog}
      aria-label="批量导入与配对"
      onCancel={() => {
        reset();
        onClose();
      }}
      className="w-[720px] max-w-[94vw] rounded-xl border border-surface-700 bg-surface-900 text-slate-100 p-5 backdrop:bg-black/70 text-xs"
    >
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-semibold">批量导入与短剧配对</h2>
        <button
          title="关闭批量导入"
          onClick={() => {
            reset();
            onClose();
          }}
        >
          <X size={16} />
        </button>
      </div>
      <p className="text-slate-400 mb-3 leading-relaxed">
        按 S01_01、EP01-02、scene1_shot2、纯序号等常见命名自动配对画面与配音。确认前可改配对、单独入库或加入配乐。
      </p>
      <div className="flex gap-2 mb-4">
        <button
          className="flex items-center gap-1.5 px-3 py-2 rounded bg-indigo-600 hover:bg-indigo-500"
          onClick={() => void load(false)}
        >
          <Files size={14} />
          选择多个文件
        </button>
        <button
          className="flex items-center gap-1.5 px-3 py-2 rounded bg-surface-800 hover:bg-surface-700"
          onClick={() => void load(true)}
        >
          <FolderOpen size={14} />
          导入整个文件夹
        </button>
      </div>

      {!assets.length ? (
        <p className="text-slate-500 py-8 text-center">尚未选择素材。桌面版与浏览器均可多选文件或文件夹。</p>
      ) : (
        <div className="space-y-4 max-h-[52vh] overflow-auto">
          <section>
            <h3 className="font-semibold mb-2">配对预览 · {rows.length}</h3>
            <div className="space-y-2">
              {rows.map((row, index) => (
                <div key={row.key + index} className="grid grid-cols-[88px_1fr_1fr] gap-2 bg-surface-950 p-2 rounded">
                  <input
                    aria-label={`配对标题 ${row.key}`}
                    value={row.title}
                    onChange={(e) =>
                      setRows((current) =>
                        current.map((item, i) => (i === index ? { ...item, title: e.target.value } : item)),
                      )
                    }
                    className="bg-surface-900 border border-surface-700 rounded px-2 py-1"
                  />
                  <select
                    aria-label={`画面配对 ${row.key}`}
                    value={row.pictureId}
                    onChange={(e) =>
                      setRows((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, pictureId: e.target.value } : item,
                        ),
                      )
                    }
                    className="bg-surface-900 border border-surface-700 rounded px-2 py-1"
                  >
                    <option value="">无画面</option>
                    {pictures.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.file_name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`配音配对 ${row.key}`}
                    value={row.voiceId}
                    onChange={(e) =>
                      setRows((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, voiceId: e.target.value } : item,
                        ),
                      )
                    }
                    className="bg-surface-900 border border-surface-700 rounded px-2 py-1"
                  >
                    <option value="">无配音</option>
                    {voices.map((asset) => (
                      <option key={asset.id} value={asset.id}>
                        {asset.file_name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              {!rows.length && <p className="text-slate-500">没有自动配对成功的条目。</p>}
            </div>
          </section>

          <section>
            <h3 className="font-semibold mb-2">未配对 · {unpairedIds.length}</h3>
            <div className="space-y-1">
              {unpairedIds.map((id) => {
                const asset = byId.get(id);
                if (!asset) return null;
                const role = classifyMediaRole(asset.file_name, asset.kind);
                return (
                  <div key={id} className="flex items-center gap-2 bg-surface-950 p-2 rounded">
                    <span className="flex-1 truncate">{asset.file_name}</span>
                    {role === "picture" ? (
                      <button className="text-indigo-300" onClick={() => assignUnpaired(id, "picture")}>
                        指定为画面
                      </button>
                    ) : (
                      <button className="text-emerald-300" onClick={() => assignUnpaired(id, "voice")}>
                        指定为配音
                      </button>
                    )}
                    <button className="text-slate-300" onClick={() => assignUnpaired(id, "bin")}>
                      仅入库
                    </button>
                  </div>
                );
              })}
              {!unpairedIds.length && <p className="text-slate-500">没有未配对素材。</p>}
            </div>
          </section>

          <section>
            <h3 className="font-semibold mb-2">配乐 · {musicIds.length}</h3>
            {musicIds.map((id) => (
              <p key={id} className="text-slate-300">
                {byId.get(id)?.file_name}
              </p>
            ))}
            {!musicIds.length && <p className="text-slate-500">未识别到配乐文件。</p>}
          </section>
        </div>
      )}

      <div className="mt-4 flex items-center justify-between">
        <label className="flex items-center gap-2 text-slate-300">
          <input
            type="checkbox"
            checked={createShots}
            onChange={(e) => setCreateShots(e.target.checked)}
          />
          按序号批量建镜并加入时间线
        </label>
        <div className="flex gap-2">
          <button
            className="px-3 py-2"
            onClick={() => {
              reset();
              onClose();
            }}
          >
            取消
          </button>
          <button
            disabled={!assets.length}
            className="px-3 py-2 rounded bg-indigo-600 disabled:opacity-40"
            onClick={confirm}
          >
            确认导入
          </button>
        </div>
      </div>
    </dialog>
  );
}
