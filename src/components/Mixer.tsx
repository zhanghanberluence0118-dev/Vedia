import { useEffect, useRef, useState } from "react";
import { SlidersHorizontal, Volume2, VolumeX, X } from "lucide-react";
import { type Bus, musicDuration } from "../lib/audio";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot, BgmClip } from "../types/vedia";

const labels = { picture: "原声", voice: "配音", music: "配乐" } as const;
const buses = Object.keys(labels) as Bus[];

interface MixerProps {
  shot: AssembledShot | null;
  music: BgmClip[];
  totalUs: number;
  gain: number;
  solo: Bus | null;
  setSolo: (bus: Bus | null) => void;
}

export function Mixer({ shot, music, totalUs, gain, solo, setSolo }: MixerProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const now = useWorkbenchStore((s) => s.playheadUs);
  const updateTake = useWorkbenchStore((s) => s.updateTake);
  const updateBgm = useWorkbenchStore((s) => s.updateBgm);
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    }
    function close(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const attenuation = gain < 1 ? ` −${(-20 * Math.log10(gain)).toFixed(1)} dB` : "";
  return (
    <div ref={ref} className="absolute top-3 right-3 z-20 text-xs">
      <div className="flex gap-1 justify-end">
        {solo && (
          <button
            className="flex items-center gap-1 bg-amber-300 text-amber-950 px-2 rounded"
            onClick={() => setSolo(null)}
            aria-label="退出独听"
          >
            {labels[solo]}独听 <X size={12} />
          </button>
        )}
        <button
          ref={trigger}
          aria-label="调音台"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`flex items-center gap-1 rounded px-2 py-1.5 border shadow ${open ? "bg-indigo-900 border-indigo-400" : "bg-surface-900/90 border-surface-700 hover:bg-surface-800"}`}
        >
          <SlidersHorizontal size={13} />
          调音台{attenuation}
        </button>
      </div>
      {open && (
        <section
          aria-label="混音监听"
          className="absolute top-full right-0 mt-1.5 w-[302px] max-h-[55vh] overflow-y-auto rounded-lg border border-surface-700 bg-surface-900 p-3 shadow-xl"
        >
          <div className="flex items-center justify-between gap-3">
            <strong className="truncate">{shot?.title ?? "无镜头"}</strong>
            <button aria-label="关闭调音台" onClick={() => setOpen(false)}>
              <X size={15} />
            </button>
          </div>
          <div className="flex items-center gap-1.5 mt-2 text-[11px]">
            <span className="text-slate-400 mr-auto">独听 · 仅预览</span>
            {[null, ...buses].map((bus) => (
              <button
                key={bus ?? "all"}
                aria-label={bus ? "独听" + labels[bus] : "全混监听"}
                aria-pressed={solo === bus}
                onClick={() => setSolo(solo === bus ? null : bus)}
                className={`rounded px-2 py-1 ${solo === bus ? "bg-amber-300 text-amber-950" : "bg-surface-800 hover:bg-surface-700"}`}
              >
                {bus ? labels[bus] : "全混"}
              </button>
            ))}
          </div>
          <div className="mt-2 divide-y divide-surface-800">
            {(["picture", "voice"] as const).map((bus) => {
              const take = bus === "picture" ? shot?.picture_take : shot?.voice_take;
              const asset = bus === "picture" ? shot?.picture_asset : shot?.voice_asset;
              return shot && take && asset?.has_audio ? (
                <Channel
                  key={take.id}
                  name={labels[bus]}
                  label={take.label}
                  track={take}
                  active={!solo || solo === bus}
                  update={(patch) => updateTake(shot.shot_id, bus, take.id, patch)}
                />
              ) : (
                <p key={bus} className="py-2 text-slate-500">
                  此镜无{labels[bus]}
                </p>
              );
            })}
            {!music.length && <p className="py-2 text-slate-500">本集无配乐</p>}
            {music.map((clip, i) => {
              const time = now - clip.timeline_start_us;
              return (
                <Channel
                  key={clip.id}
                  name={"配乐 " + (i + 1)}
                  label={clip.label}
                  track={clip}
                  active={
                    (!solo || solo === "music") && time >= 0 && time < musicDuration(clip, totalUs)
                  }
                  update={(patch) => updateBgm(clip.id, patch)}
                />
              );
            })}
          </div>
          <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">
            静音与音量写入工程。
            {gain < 1
              ? "整集等比监听" + attenuation + "，导出保留设定音量。"
              : "导出前请留意多轨叠加可能过载。"}
          </p>
        </section>
      )}
    </div>
  );
}

interface Levels {
  volume: number;
  muted?: boolean;
}
function Channel({
  name,
  label,
  track,
  active,
  update,
}: {
  name: string;
  label: string;
  track: Levels;
  active: boolean;
  update: (patch: Partial<Levels>) => void;
}) {
  return (
    <div className="py-2">
      <div className="flex gap-2 items-center">
        <span className={active && !track.muted ? "text-indigo-300" : "text-slate-500"}>{name}</span>
        <span className="flex-1 truncate text-slate-400" title={label}>
          {label}
        </span>
        <button
          className={track.muted ? "text-amber-300" : "text-slate-300"}
          aria-label={name + "静音"}
          aria-pressed={!!track.muted}
          onClick={() => update({ muted: !track.muted })}
        >
          {track.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
      </div>
      <div className="flex gap-2 items-center mt-1.5">
        <input
          className="flex-1 h-1 accent-indigo-400"
          type="range"
          aria-label={name + "音量"}
          min="0"
          max="2"
          step="0.01"
          value={track.volume}
          onChange={(e) => update({ volume: Number(e.target.value) })}
        />
        <button
          className="w-10 text-right font-mono text-[11px]"
          title="恢复至 100%"
          onClick={() => update({ volume: 1 })}
        >
          {Math.round(track.volume * 100)}%
        </button>
      </div>
    </div>
  );
}
