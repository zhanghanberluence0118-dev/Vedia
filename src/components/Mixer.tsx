import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Headphones, SlidersHorizontal, Volume2, VolumeX, X } from "lucide-react";
import { useWorkbenchCommand } from "../lib/commands";
import { type Bus, musicDuration } from "../lib/audio";
import { peakLabel } from "../lib/mixAnalysis";
import { assembleEpisode, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot, BgmClip } from "../types/vedia";
import { MixCheck } from "./MixCheck";
import { LevelMeter } from "./LevelMeter";
import { LOUDNESS_TARGETS, resolveLoudnessTarget } from "../lib/loudness";
import { DEFAULT_DUCKING_DEPTH, resolveDuckingDepth } from "../lib/ducking";
import "../styles/mixer.css";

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
  const [db, setDb] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const serial = useStore((s) => s.documentSerial);
  const project = useStore((s) => s.project);
  const episode = project.active_episode_id;
  const available = useMemo(() => {
    if (!open && !solo) return null;
    const shots = assembleEpisode(project);
    return {
      picture: shots.some((s) => s.picture_asset?.has_audio),
      voice: shots.some((s) => s.voice_asset?.has_audio),
      music: music.some((c) => musicDuration(c, totalUs) > 0),
    };
  }, [open, solo, project, music, totalUs]);
  useEffect(() => {
    if (solo && available && !available[solo]) setSolo(null);
  }, [solo, available, setSolo]);
  const { updateTake, updateBgm } = useStore.getState();
  useWorkbenchCommand("mixer", () => setOpen((v) => !v));
  function dismiss() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    setOpen(false);
  }, [serial, episode]);
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    const sheet = panel.current;
    sheet.focus({ preventScroll: true });
    // Toolbar height changes when workspace modes move to a second row.
    const fit = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      if (anchor) sheet.style.setProperty("--mix-top", Math.ceil(anchor.bottom + 6) + "px");
    };
    fit();
    const resize = new ResizeObserver(fit);
    if (ref.current?.parentElement) resize.observe(ref.current.parentElement);
    window.addEventListener("resize", fit);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    }
    function close(e: KeyboardEvent) {
      if (!e.defaultPrevented && !e.isComposing && e.key === "Escape") {
        e.preventDefault();
        dismiss();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const attenuation = gain < 1 ? " " + peakLabel(gain) + " dB" : "";
  return (
    <div ref={ref} className="viewer-mix">
      {solo && (
        <button
          className="mix-solo"
          onClick={() => setSolo(null)}
          aria-label="退出独听"
          title="退出独听"
        >
          <Headphones size={14} />
          {labels[solo]}独听
          <X size={12} />
        </button>
      )}
      <button
        ref={trigger}
        aria-label="调音台"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={"调音台" + attenuation}
        className="vd-icon viewer-mix-open"
      >
        <SlidersHorizontal size={16} />
        <span>调音台{attenuation}</span>
      </button>
      {open && (
        <section aria-label="混音监听" ref={panel} tabIndex={-1} className="viewer-mix-panel vd-glass">
          <div className="mix-head">
            <h2>调音台</h2>
            <span title={shot?.title}>{shot?.title ?? "无镜头"}</span>
            <button
              className="mix-action mix-unit"
              aria-label="以分贝显示音量"
              aria-pressed={db}
              title="切换百分比和分贝"
              onClick={() => setDb(!db)}
            >
              {db ? "dB" : "%"}
            </button>
            <button className="vd-icon" aria-label="关闭调音台" onClick={dismiss}>
              <X size={16} />
            </button>
          </div>
          <div className="mix-tabs" role="group" aria-label="独听 · 仅预览">
            {[null, ...buses].map((bus) => (
              <button
                key={bus ?? "all"}
                aria-label={bus ? "独听" + labels[bus] : "全混监听"}
                aria-pressed={solo === bus}
                disabled={!!bus && !available?.[bus]}
                title={bus && !available?.[bus] ? "本集无" + labels[bus] : undefined}
                onClick={() => setSolo(solo === bus ? null : bus)}
              >
                {bus ? labels[bus] : "全混"}
              </button>
            ))}
          </div>
          <LevelMeter music={music} totalUs={totalUs} />
          <MixFinish />
          <div className="mix-channels">
            {(["picture", "voice"] as const).map((bus) => {
              const take = bus === "picture" ? shot?.picture_take : shot?.voice_take;
              const asset = bus === "picture" ? shot?.picture_asset : shot?.voice_asset;
              return shot && take && asset?.has_audio ? (
                <Channel
                  key={take.id}
                  name={labels[bus]}
                  label={take.label || asset.file_name}
                  track={take}
                  db={db}
                  start={shot.timeline_start_us}
                  duration={Math.min(shot.duration_us, take.trim_out_us - take.trim_in_us)}
                  enabled={!solo || solo === bus}
                  update={(patch) => updateTake(shot.shot_id, bus, take.id, patch)}
                />
              ) : (
                <p key={bus} className="mix-missing">
                  此镜无{labels[bus]}
                </p>
              );
            })}
            {!music.length && <p className="mix-missing">本集无配乐</p>}
            {music.map((clip, i) => (
              <Channel
                key={clip.id}
                name={"配乐 " + (i + 1)}
                label={clip.label}
                track={clip}
                db={db}
                start={clip.timeline_start_us}
                duration={musicDuration(clip, totalUs)}
                enabled={!solo || solo === "music"}
                update={(patch) => updateBgm(clip.id, patch)}
              />
            ))}
          </div>
          <MixCheck
            totalUs={totalUs}
            hasTracks={!!available && Object.values(available).some(Boolean)}
          />
          <p className="mix-hint">
            {gain < 1 ? "监听等比衰减" + attenuation + "。" : "独听仅影响预览。"}
            峰值按导出混音计算，含音量、静音和淡变。
          </p>
        </section>
      )}
    </div>
  );
}

function MixFinish() {
  const settings = useStore((s) => s.project.settings);
  const { updateProjectMeta } = useStore.getState();
  const target = resolveLoudnessTarget(settings.loudness_lufs);
  const ducking = !!settings.music_ducking;
  const depth = resolveDuckingDepth(settings.ducking_depth ?? DEFAULT_DUCKING_DEPTH);
  return (
    <div className="mix-finish">
      <label>
        响度
        <select
          aria-label="目标响度"
          value={target ?? ""}
          onChange={(e) =>
            updateProjectMeta({
              loudness_lufs: e.target.value ? (Number(e.target.value) as -14 | -16) : null,
            })
          }
        >
          <option value="">关闭</option>
          {LOUDNESS_TARGETS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <label className="mix-duck">
        <input
          type="checkbox"
          aria-label="配乐闪避"
          checked={ducking}
          onChange={(e) => updateProjectMeta({ music_ducking: e.target.checked })}
        />
        配乐闪避
      </label>
      <label>
        压低深度
        <input
          type="range"
          aria-label="闪避深度"
          min="0.2"
          max="0.7"
          step="0.05"
          disabled={!ducking}
          value={depth}
          onChange={(e) => updateProjectMeta({ ducking_depth: e.currentTarget.valueAsNumber })}
        />
      </label>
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
  enabled,
  db,
  start,
  duration,
  update,
}: {
  name: string;
  label: string;
  track: Levels;
  enabled: boolean;
  db: boolean;
  start: number;
  duration: number;
  update: (patch: Partial<Levels>) => void;
}) {
  // Subscribe only to crossings into or out of this clip, never every tick.
  const active = useStore((s) => s.playheadUs >= start && s.playheadUs < start + duration);
  const finish = useStore((s) => s.finishEditing);
  const percent = Math.round(track.volume * 100);
  const display = db ? peakLabel(track.volume) + " dB" : percent + "%";
  return (
    <div
      className="mix-channel"
      data-live={(active && enabled && !track.muted && track.volume > 0) || undefined}
    >
      <div className="mix-track">
        <span>{name}</span>
        <span title={label}>{label}</span>
        <button
          className="vd-icon"
          aria-label={name + "静音"}
          aria-pressed={!!track.muted}
          title={track.muted ? "取消静音" : "静音"}
          onClick={() => update({ muted: !track.muted })}
        >
          {track.muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
        </button>
      </div>
      <div className="mix-fader">
        <input
          className="viewer-mix-slider"
          type="range"
          aria-label={name + "音量"}
          aria-valuetext={display}
          style={{ "--fill": percent / 2 + "%" } as CSSProperties}
          min="0"
          max="2"
          step="0.01"
          value={track.volume}
          onPointerDown={finish}
          onPointerUp={finish}
          onPointerCancel={finish}
          onBlur={finish}
          onKeyDown={(e) => {
            if (!e.key.startsWith("Arrow") || e.ctrlKey || e.metaKey || e.altKey) return;
            e.stopPropagation();
            if (!e.shiftKey) return;
            e.preventDefault();
            const step = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -10 : 10;
            update({ volume: Math.min(200, Math.max(0, percent + step)) / 100 });
          }}
          onChange={(e) => update({ volume: e.currentTarget.valueAsNumber })}
        />
        <button
          className="mix-level"
          aria-label={name + "恢复至 100%"}
          title="恢复至 100%"
          onClick={() => {
            finish();
            update({ volume: 1 });
            finish();
          }}
        >
          {display}
        </button>
      </div>
    </div>
  );
}
