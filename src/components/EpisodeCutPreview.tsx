import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  Captions,
  Clapperboard,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import type { Episode, EpisodeCut, Project } from "../types/vedia";
import { assembleEpisode } from "../store/useWorkbenchStore";
import { envelope, monitorGain } from "../lib/audio";
import { scrubTime, videoPosition } from "../lib/monitor";
import { usePreviewMedia } from "../lib/preview";
import { shotAt } from "../lib/timeline";
import { episodeLength } from "../lib/transport";
import { formatTimecode, frameUs, nearestFrame } from "../lib/time";
import { audioTracks, clearIdleMedia, cueAt, MAX_IDLE_MUSIC, syncMedia } from "./AudioClip";
import { Modal } from "./Modal";

type Cue = ReturnType<typeof audioTracks>["voice"][number];

// This clock is local to the saved edit. Its transport must never seek,
// pause, mute, or replace the episode underneath the sheet.
function useClock(initial: number, total: number) {
  const cursor = useRef(initial);
  const generation = useRef(0);
  const [time, setTime] = useState(initial);
  const [playing, setPlaying] = useState(true);
  const [notice, setNotice] = useState("");
  const request = generation.current;

  function seek(position: number, options?: { total?: number; playing?: boolean; notice?: string }) {
    generation.current++;
    const end = options?.total ?? total;
    cursor.current = Math.min(end, Math.max(0, Math.round(position)));
    setPlaying(!!options?.playing && cursor.current < end);
    setNotice(options?.notice ?? "");
    setTime(cursor.current);
  }
  function toggle() {
    seek(!playing && cursor.current >= total ? 0 : cursor.current, { playing: !playing });
  }
  function blocked() {
    if (request !== generation.current || !playing) return;
    seek(cursor.current, { notice: "浏览器已暂停播放，请点播放继续。" });
  }
  useEffect(() => {
    if (!playing) return;
    const base = cursor.current;
    const start = performance.now();
    let handle = 0;
    function tick(now: number) {
      if (request !== generation.current) return;
      const elapsed = Math.max(0, now - start);
      cursor.current = Math.min(total, base + Math.round(elapsed * 1000));
      setTime(cursor.current);
      if (cursor.current === total) setPlaying(false);
      else handle = requestAnimationFrame(tick);
    }
    function hidden() {
      if (document.hidden) seek(cursor.current);
    }
    handle = requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      cancelAnimationFrame(handle);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [playing, total, request]);
  return { time, playing, toggle, seek, blocked, notice };
}

function usePlayer<T extends HTMLMediaElement>(
  id: string | undefined,
  url: string | undefined,
  seconds: number | null,
  playing: boolean,
  gain: number,
  blocked: () => void,
) {
  const ref = useRef<T>(null);
  const active = useRef<string>();
  const pending = useRef(false);
  function sync() {
    pending.current = false;
    const el = ref.current;
    if (!el || !url || el.error || el.getAttribute("src") !== url) return;
    if (seconds === null) {
      if (!el.paused) el.pause();
      return;
    }
    // WebKit can settle at the previous frame if two paused seeks overlap.
    // Commit just the latest position after the in-flight seek completes.
    if (!playing && el.seeking) {
      if (!el.paused) el.pause();
      pending.current = true;
      return;
    }
    syncMedia(el, seconds, playing, gain, 1, () => {
      if (active.current === id) blocked();
    });
  }
  useLayoutEffect(() => {
    const changed = active.current !== id;
    active.current = id;
    const el = ref.current;
    if (!el) return;
    // A new cut can use the exact same file with a one-frame offset.
    // Stop the old clock to force an exact seek on this first sync.
    if (changed && !el.paused) el.pause();
    if (url) sync();
    else {
      pending.current = false;
      clearIdleMedia(el);
    }
  });
  useEffect(() => {
    const el = ref.current;
    return () => {
      if (!el || el.isConnected) return;
      el.removeAttribute("src");
      clearIdleMedia(el);
    };
  }, []);
  return {
    ref,
    src: url,
    onLoadedMetadata: sync,
    onSeeked() {
      if (pending.current) sync();
    },
  };
}

function Track({
  cue,
  side,
  time,
  playing,
  gain,
  blocked,
  report,
}: {
  cue: Cue | null;
  side: number;
  time: number;
  playing: boolean;
  gain: number;
  blocked: () => void;
  report: (url: string, failed: boolean) => void;
}) {
  const elapsed = cue ? time - cue.startUs : -1;
  const duration = cue ? cue.endUs - cue.startUs : 0;
  const seconds =
    cue && elapsed >= 0 && elapsed < duration ? (cue.clip.trim_in_us + elapsed) / 1e6 : null;
  const fade = cue && "timeline_start_us" in cue.clip ? envelope(cue.clip, duration, elapsed) : 1;
  const level = cue && !cue.clip.muted ? gain * cue.clip.volume * fade : 0;
  const props = usePlayer<HTMLAudioElement>(
    cue ? side + "/" + cue.clip.id : undefined,
    cue?.url,
    seconds,
    playing,
    level,
    blocked,
  );
  return (
    <audio
      {...props}
      preload="metadata"
      onLoadedMetadata={(e) => {
        props.onLoadedMetadata();
        if (cue && e.currentTarget.currentSrc === e.currentTarget.src) report(cue.url, false);
      }}
      onError={(e) => {
        const el = e.currentTarget;
        if (
          cue &&
          el.getAttribute("src") === cue.url &&
          (!el.currentSrc || el.currentSrc === el.src) &&
          el.error?.code !== 1
        )
          report(cue.url, true);
      }}
    />
  );
}

function edition(project: Project, episode: Episode, cut: EpisodeCut | null) {
  const clips = (cut ?? episode).bgm_clips;
  const content = cut ? { ...episode, scenes: cut.scenes, bgm_clips: clips } : episode;
  const shots = assembleEpisode({ ...project, episodes: [content], active_episode_id: episode.id });
  const duration = episodeLength(shots);
  return {
    name: cut?.name ?? "当前剪辑",
    shots,
    hasVideo: shots.some((s) => s.picture_asset?.kind === "video"),
    duration,
    tracks: audioTracks(shots, clips, project.assets, duration),
    normal: monitorGain(shots, clips, duration),
  };
}

type Props = {
  project: Project;
  episode: Episode;
  cut: EpisodeCut | null;
  pair?: readonly [EpisodeCut, EpisodeCut | null];
  start: number;
  close: () => void;
};
export default function EpisodeCutPreview({ project, episode, cut, pair, start, close }: Props) {
  const versions = useMemo(
    () => (pair ?? [cut]).map((value) => edition(project, episode, value)),
    [project, episode, cut, pair],
  );
  const [side, setSide] = useState(pair && cut === pair[1] ? 1 : 0);
  const { name, shots, duration, tracks, normal } = versions[side];
  const [muted, mute] = useState(false);
  const [subtitles, showCaptions] = useState(true);
  const [failedSounds, setFailedSounds] = useState(() => new Set<string>());
  const play = useRef<HTMLButtonElement>(null);
  const { time, playing, toggle: toggleClock, seek, blocked, notice } = useClock(start, duration);
  const frame = frameUs(project.settings.fps);
  const index = shotAt(shots, time);
  const shot = shots[index];
  const picture = shot?.picture_asset;
  const source = usePreviewMedia(picture);
  const preparing = source.status === "preparing";
  // Crossing a cut would unsubscribe from and cancel a slow conversion.
  // Keep the user's position, while still allowing navigation and A/B.
  useLayoutEffect(() => {
    if (preparing && playing) seek(time);
  }, [preparing, playing]);
  function toggle() {
    if (!preparing) toggleClock();
  }
  const quality = source.status === "proxy" ? (source.canPrepare ? "轻量预览" : "兼容预览") : "";
  const message =
    notice ||
    (preparing || quality
      ? ""
      : source.message ||
        (shot?.picture_take && !source.url ? "原片离线，请在素材管理中重新连接。" : ""));
  function report(url: string, failed: boolean) {
    if (failedSounds.has(url) === failed) return;
    setFailedSounds((was) => {
      const next = new Set(was);
      if (failed) next.add(url);
      else next.delete(url);
      return next;
    });
  }
  function failedHere(cues: Cue[]) {
    const cue = cueAt(cues, time, false);
    return !!cue && !cue.clip.muted && cue.clip.volume > 0 && failedSounds.has(cue.url);
  }
  const soundIssue =
    failedSounds.size > 0 && (failedHere(tracks.voice) || tracks.music.some(failedHere));
  const soundNote = muted
    ? ""
    : cueAt(tracks.offline, time, false)
      ? "部分声音离线"
      : soundIssue
        ? "声音播放异常"
        : "";
  // Changing between an original and its proxy must not resize the frame.
  const status = soundNote || quality;
  const detail = soundNote
    ? "部分配音或配乐无法播放，请在素材管理中检查原件。"
    : quality
      ? source.message
      : shot?.title;
  const gain = muted ? 0 : normal;
  const volume = shot?.picture_take && !shot.picture_take.muted ? shot.picture_take.volume * gain : 0;
  const available = !preparing && source.status !== "error" && source.url;
  const url = picture?.kind === "video" && available ? available : undefined;
  const video = usePlayer<HTMLVideoElement>(
    shot ? side + "/" + shot.shot_id : undefined,
    url,
    shot ? videoPosition(shot, time, frame) : null,
    playing,
    volume,
    blocked,
  );

  // As in the program monitor, reserve existing WebKit elements for later
  // voices and music. Idle tracks keep no source and allocate no decoder.
  function track(cues: Cue[], key: string, reserve: boolean) {
    const cue = cueAt(cues, time, playing && reserve);
    return cue || (playing && reserve) ? (
      <Track
        key={key}
        cue={cue}
        side={side}
        time={time}
        gain={gain}
        playing={playing}
        blocked={blocked}
        report={report}
      />
    ) : null;
  }
  useLayoutEffect(() => {
    play.current?.focus();
  }, []);
  function move(offset: number) {
    const destination = shots[index + offset];
    if (destination) seek(destination.timeline_start_us);
  }
  // Follow the shot, even when a preceding edit changed its timeline offset.
  // Never let the shorter of two trims spill into the next shot.
  function switchTo(other: number) {
    if (!pair || other === side) return;
    const next = versions[other];
    const match = next.shots.find((s) => s.shot_id === shot.shot_id);
    let position = time;
    let notice = "";
    if (time === duration) position = next.duration;
    else if (match) {
      const elapsed = time - shot.timeline_start_us;
      // The exclusive out point may round up to the next microsecond.
      // Use the same frame count as the source monitor.
      const last = Math.max(0, (nearestFrame(match.duration_us, frame) - 1) * frame);
      position = match.timeline_start_us + (elapsed < match.duration_us ? elapsed : last);
    } else
      notice =
        time > next.duration
          ? "另一版没有这一镜，已定位到片尾。"
          : "另一版没有这一镜，已按原时间定位。";
    seek(position, { playing, total: next.duration, notice });
    setSide(other);
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || e.defaultPrevented) return;
    if (pair && (e.code === "KeyA" || e.code === "KeyB")) {
      e.preventDefault();
      switchTo(e.code === "KeyA" ? 0 : 1);
      return;
    }
    switch (e.code || e.key) {
      case "KeyK":
        if (playing) seek(time);
        break;
      case "Space":
      case " ":
        if (e.target instanceof HTMLButtonElement && e.target !== play.current) return;
        if (!e.repeat) toggle();
        break;
      case "Comma":
      case "Period":
      case "ArrowLeft":
      case "ArrowRight": {
        const by = (e.shiftKey ? 10 : 1) * (e.key === "ArrowRight" || e.code === "Period" ? 1 : -1);
        seek(Math.round((nearestFrame(time, frame) + by) * frame));
        break;
      }
      case "Home":
        seek(0);
        break;
      case "End":
        seek(duration);
        break;
      case "ArrowUp":
        move(-1);
        break;
      case "ArrowDown":
        move(1);
        break;
      default:
        return;
    }
    e.preventDefault();
  }
  return (
    <Modal label="方案预览" className="cuts-preview" close={close}>
      <div
        className="cuts-viewer"
        onKeyDown={keys}
        style={{ "--cut-ratio": project.settings.width / project.settings.height } as CSSProperties}
      >
        <header className={"cuts-header" + (pair ? " is-paired" : "")}>
          <h2>方案预览</h2>
          {pair ? (
            <div className="cuts-switch" role="group" aria-label="切换剪辑">
              {versions.map((v, i) => (
                <button
                  key={i}
                  aria-pressed={side === i}
                  aria-keyshortcuts={i ? "B" : "A"}
                  title={v.name}
                  onClick={() => switchTo(i)}
                >
                  <kbd>{i ? "B" : "A"}</kbd>
                  <span>{v.name}</span>
                </button>
              ))}
            </div>
          ) : (
            <span>{name}</span>
          )}
          <button className="vd-icon" aria-label="关闭方案预览" onClick={close}>
            <X aria-hidden size={16} />
          </button>
        </header>
        <div className="cuts-matte" onClick={toggle}>
          <div className="cuts-image">
            {versions.some((v) => v.hasVideo) && (
              <video
                {...video}
                hidden={!url}
                playsInline
                preload={url?.startsWith("blob:") ? "metadata" : "auto"}
                onError={source.onError}
              />
            )}
            {picture?.kind === "image" && available && (
              <img alt={picture.file_name} draggable={false} src={available} onError={source.onError} />
            )}
            {!available && (
              <div className="cuts-offline" role={preparing ? "status" : undefined}>
                <Clapperboard aria-hidden size={26} />
                {preparing ? source.message : shot?.picture_take ? "画面不可用" : "待补画面"}
              </div>
            )}
            {!preparing && subtitles && shot?.subtitle_enabled && shot.dialogue_text && (
              <p>{shot.dialogue_text}</p>
            )}
          </div>
        </div>
        {!!tracks.voice.length && track(tracks.voice, "voice", true)}
        {tracks.music.map((cues, i) => track(cues, "music" + i, i < MAX_IDLE_MUSIC))}
        {message && (
          <p className="cuts-play-message" role="status">
            {message}
          </p>
        )}
        <footer>
          <input
            className="cuts-track"
            type="range"
            min={0}
            max={duration}
            step={1}
            value={time}
            style={{ "--cut-progress": (time / duration) * 100 + "%" } as CSSProperties}
            aria-label="方案播放位置"
            aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
            aria-valuetext={formatTimecode(time)}
            onChange={(e) => seek(scrubTime(Number(e.target.value) / duration, duration, frame))}
          />
          <div className={"cuts-transport" + (status ? " has-note" : "")}>
            <span className="cuts-now">
              {formatTimecode(time)} <span> / {formatTimecode(duration)}</span>
            </span>
            <div>
              <button
                className="vd-icon"
                disabled={!index}
                aria-label="上一镜"
                onClick={() => move(-1)}
              >
                <SkipBack aria-hidden size={15} />
              </button>
              <button
                ref={play}
                className="vd-icon"
                aria-disabled={preparing || undefined}
                aria-label={playing ? "暂停方案" : "播放方案"}
                onClick={toggle}
              >
                {playing ? (
                  <Pause aria-hidden size={17} fill="currentColor" />
                ) : (
                  <Play aria-hidden size={17} fill="currentColor" />
                )}
              </button>
              <button
                className="vd-icon"
                disabled={index + 1 >= shots.length}
                aria-label="下一镜"
                onClick={() => move(1)}
              >
                <SkipForward aria-hidden size={15} />
              </button>
            </div>
            <div>
              <span
                className={"cuts-now" + (soundNote ? " has-warning" : "")}
                role={status ? "status" : undefined}
                title={detail}
              >
                {status || index + 1 + " / " + shots.length + " · " + shot?.title}
              </span>
              <button
                className="vd-icon"
                aria-label="方案字幕"
                aria-pressed={subtitles}
                onClick={() => showCaptions(!subtitles)}
              >
                <Captions aria-hidden size={16} />
              </button>
              <button
                className="vd-icon"
                aria-label="方案静音"
                aria-pressed={muted}
                onClick={() => mute(!muted)}
              >
                {muted ? <VolumeX aria-hidden size={16} /> : <Volume2 aria-hidden size={16} />}
              </button>
            </div>
          </div>
        </footer>
      </div>
    </Modal>
  );
}
