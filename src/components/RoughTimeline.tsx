import {
  ArrowLeft,
  ArrowRight,
  BetweenHorizontalStart,
  BookmarkPlus,
  Captions,
  ChevronDown,
  Copy,
  MousePointer2,
  Film,
  Flag,
  Magnet,
  Mic,
  Minus,
  Music2,
  Plus,
  Scan,
  Trash2,
  Video,
  ZoomIn,
} from "lucide-react";
import { useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { errorMessage, isTauriEnv, pickAndProbeMedia } from "../lib/api";
import { requestDeleteShots } from "../lib/commands";
import { sampleSheet } from "../lib/sampleMedia";
import { formatTimecode, frameUs, nearestFrame } from "../lib/time";
import { trackWindow } from "../lib/timeline";
import { episodeLength } from "../lib/transport";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import type { ReviewControls } from "./DirectorReview";
import { LibraryMenu, menuBelow, type MenuAction, type MenuPosition } from "./LibraryControls";
import { EpisodePicker } from "./ShotReel";
import { RangeControls } from "./RangeControls";
import { SplitButton } from "./SplitButton";
import { TrimEditor } from "./TrimEditor";
import { MusicRail, TimelineMusic, type MusicChoice } from "./TimelineMusic";
import { TimelineFeedback, TimelinePlayhead, TimelineRuler } from "./TimelineRuler";
import { TimelineTracks } from "./TimelineTracks";
import { useTimelineDrag } from "./useTimelineDrag";
import { LEAD, useTimelineView } from "./useTimelineView";
import "./timeline.css";

interface TimelineProps {
  review: ReviewControls;
  transcriptOpen: boolean;
  toggleTranscript: () => void;
}

export function RoughTimeline(props: TimelineProps) {
  const episode = useWorkbenchStore((s) => s.project.id + "/" + s.project.active_episode_id);
  return <Timeline key={episode} {...props} />;
}

function Timeline({ review, transcriptOpen, toggleTranscript }: TimelineProps) {
  const project = useWorkbenchStore((s) => s.project);
  const primary = useWorkbenchStore((s) => s.selectedShotId);
  const ids = useWorkbenchStore((s) => s.selectedShotIds);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const selected = useMemo(() => new Set(ids), [ids]);
  const pending = useMemo(() => review.items.filter((item) => !item.mark.resolved), [review.items]);
  const shots = useMemo(() => assembleEpisode(project), [project]);
  const ep = project.episodes.find((e) => e.id === project.active_episode_id) ?? project.episodes[0];
  const sample = useMemo(() => shots.some((s) => !!sampleSheet(s.picture_asset)), [shots]);
  const localVideo = useMemo(
    () =>
      shots.some(
        ({ picture_asset: asset }) => asset?.kind === "video" && asset.source_path.startsWith("blob:"),
      ),
    [shots],
  );
  const hasVoice = useMemo(() => shots.some((s) => !!s.voice_take), [shots]);
  const hasText = useMemo(() => shots.some((s) => s.subtitle_enabled && !!s.dialogue_text), [shots]);
  const total = episodeLength(shots);
  const frame = frameUs(project.settings.fps);
  const view = useTimelineView(total, sample);
  const gesture = useTimelineDrag(view, shots);
  const { drag } = gesture;
  const { origin, width, zoom, px } = view;
  const span = useMemo(() => trackWindow(shots, origin, width, zoom), [shots, origin, width, zoom]);
  const [film, setFilm] = useState<boolean | null>(null);
  const [choice, choose] = useState<MusicChoice>({ id: "" });
  const [at, setAt] = useState<MenuPosition | null>(null);
  const { selectShot, setSelectedShots, moveShots, duplicateShots, showToast } =
    useWorkbenchStore.getState();

  function pick(shot: AssembledShot, e: MouseEvent) {
    if (!busy) selectShot(shot.shot_id, !(e.metaKey || e.ctrlKey || e.shiftKey), e);
  }
  function menu(shot: AssembledShot, e: MouseEvent<HTMLElement>) {
    e.preventDefault();
    if (busy) return;
    if (!selected.has(shot.shot_id)) selectShot(shot.shot_id, false);
    const trigger = e.currentTarget.querySelector("button") ?? e.currentTarget;
    setAt(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY, trigger } : menuBelow(trigger));
  }
  function neighbor(direction: number) {
    const edge = direction < 0 ? ids[0] : ids[ids.length - 1];
    const index = shots.findIndex((shot) => shot.shot_id === edge);
    return index < 0 ? undefined : shots[index + direction];
  }
  function move(direction: number) {
    const target = neighbor(direction);
    if (target) moveShots(ids, target.shot_id, direction < 0 ? "before" : "after");
  }

  function key(e: KeyboardEvent<HTMLElement>) {
    if (
      busy ||
      at ||
      e.defaultPrevented ||
      e.nativeEvent.isComposing ||
      (e.target instanceof Element &&
        e.target.closest(
          "input,select,textarea,dialog,[role=slider],[role=menu],.vtl-music,.vtl-music-tools",
        ))
    )
      return;
    if (e.ctrlKey || e.metaKey) {
      if (e.code !== "KeyA" || e.altKey) return;
      e.preventDefault();
      setSelectedShots(shots.map((s) => s.shot_id));
    } else if (e.key === "Escape" && primary && ids.length > 1) {
      e.preventDefault();
      setSelectedShots([primary]);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const sign = e.key === "ArrowLeft" ? -1 : 1;
      if (e.altKey) {
        e.preventDefault();
        move(sign);
      } else if (
        e.shiftKey ||
        (e.target instanceof Element && e.target.closest(".vtl-clip-body,.vtl-overview"))
      ) {
        e.preventDefault();
        const index = shots.findIndex((s) => s.shot_id === primary);
        const next = shots[index + sign];
        if (!next) return;
        selectShot(next.shot_id, !e.shiftKey, e);
        const el = view.scroll.current!;
        const x = LEAD + px(next.timeline_start_us);
        if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 24) el.scrollLeft = x - width / 2;
        requestAnimationFrame(() =>
          el
            .querySelector<HTMLButtonElement>(".vtl-clip-body[aria-current=true]")
            ?.focus({ preventScroll: true }),
        );
      }
    }
  }

  const actions: MenuAction[] = at
    ? [
        {
          label: "放大所选镜头",
          icon: ZoomIn,
          run: () => {
            const state = useWorkbenchStore.getState();
            const first = shots.find((s) => s.shot_id === ids[0]);
            const last = shots.find((s) => s.shot_id === ids[ids.length - 1]);
            if (!first || !last) return;
            state.setIsPlaying(false);
            state.setPlayheadUs(first.timeline_start_us);
            view.zoomTo(first.timeline_start_us, last.timeline_start_us + last.duration_us);
          },
        },
        {
          label: ids.length > 1 ? "标记首镜至末镜" : "标记整镜",
          icon: BetweenHorizontalStart,
          run: () => {
            const state = useWorkbenchStore.getState();
            const first = shots.find((s) => s.shot_id === ids[0])!;
            const last = shots.find((s) => s.shot_id === ids[ids.length - 1])!;
            state.setIsPlaying(false);
            state.setPlayheadUs(first.timeline_start_us);
            state.setMark("in");
            const end = nearestFrame(last.timeline_start_us + last.duration_us, frame);
            state.setPlayheadUs(Math.max(0, Math.round((end - 1) * frame)));
            state.setMark("out");
            state.setPlayheadUs(state.playheadUs);
          },
        },
        {
          label: "向前移一镜",
          icon: ArrowLeft,
          hint: "⌥ ←",
          run: () => move(-1),
          disabled: !neighbor(-1),
          separator: true,
        },
        {
          label: "向后移一镜",
          icon: ArrowRight,
          hint: "⌥ →",
          run: () => move(1),
          disabled: !neighbor(1),
        },
        { label: "复制所选镜头", icon: Copy, hint: "⌘ D", run: () => duplicateShots(ids) },
        {
          label: "删除所选镜头…",
          icon: Trash2,
          hint: "⌫",
          run: () => requestDeleteShots(ids),
          danger: true,
          separator: true,
        },
      ]
    : [];

  async function addSound(voice: boolean) {
    if (busy || (voice && !primary)) return;
    try {
      const assets = await pickAndProbeMedia("audio");
      if (!assets.length) return;
      const state = useWorkbenchStore.getState();
      if (state.project !== project || state.busyLabel || (voice && state.selectedShotId !== primary)) {
        showToast("info", "工程或所选镜头已变化，请重新添加音频。");
        return;
      }
      if (voice && primary) state.attachAssetsToShot(primary, "voice", assets);
      else {
        state.addBgmAssets(assets);
        const next = useWorkbenchStore.getState().project.episodes.find((e) => e.id === ep?.id);
        choose({ id: next?.bgm_clips.slice(-1)[0]?.id ?? "" });
      }
    } catch (err) {
      showToast("error", errorMessage(err));
    }
  }

  const music = { tracks: ep?.bgm_clips ?? [], choice, choose, busy };
  const guide =
    drag?.kind === "move"
      ? drag.drop?.at
      : drag?.kind === "trim" || drag?.kind === "music"
        ? drag.time
        : undefined;
  // The last shot can grow beyond the original scroll area. Reserve just
  // enough space while dragging to allow autoscroll to reach the source tail.
  const extension =
    drag?.kind === "trim" && drag.edge === "trim_out_us"
      ? Math.max(
          0,
          Math.min(
            px(drag.shot.picture_asset!.duration_us - drag.shot.picture_take!.trim_out_us),
            px(drag.change.offset) + 64,
          ),
        )
      : 0;
  return (
    <section
      className="vtl"
      aria-label="粗剪时间线"
      onKeyDown={key}
      data-music={Math.min(3, music.tracks.length)}
      data-voice={hasVoice || undefined}
      data-text={hasText || undefined}
    >
      <div className="vtl-tools" role="group" aria-label="时间线工具">
        <div className="vtl-edit">
          <button
            className="vtl-choice"
            aria-label="所选镜头操作"
            title={"所选镜头操作 · 共 " + shots.length + " 镜 · " + formatTimecode(total)}
            aria-haspopup="menu"
            aria-expanded={!!at}
            disabled={!ids.length || busy}
            onClick={(e) => setAt(at ? null : menuBelow(e.currentTarget))}
          >
            {ids.length > 1 ? (
              <>
                {ids.length}
                <ChevronDown size={14} />
              </>
            ) : (
              <>
                <MousePointer2 size={15} fill="currentColor" />
                <ChevronDown size={12} />
              </>
            )}
          </button>
          <SplitButton shots={shots} />
          <TrimEditor />
          <RangeControls total={total} />
          <button
            className="vd-icon"
            title="吸附切点 (S) · 按住 Alt 暂停吸附"
            aria-label="吸附切点"
            aria-keyshortcuts="S"
            aria-pressed={view.snapping}
            onClick={view.toggleSnap}
          >
            <Magnet size={16} />
          </button>
          <button
            aria-label={"审片 " + pending.length}
            aria-pressed={review.open}
            className="vtl-action"
            title="查看审片批注"
            onClick={() => review.setOpen(!review.open)}
          >
            <Flag size={16} />
            <span>审片</span>
            {pending.length > 0 && <span className="vtl-pending">{pending.length}</span>}
          </button>
          <button
            className="vtl-action"
            title="在播放头添加批注 (N)"
            aria-label="添加批注"
            onClick={review.add}
            disabled={busy}
          >
            <BookmarkPlus size={17} />
            <span>批注</span>
          </button>
        </div>
        <div className="vtl-center">
          <EpisodePicker />
          {span.overview && <span className="vtl-overview-help">双击概览放大</span>}
        </div>
        <div className="vtl-view">
          <button
            className="vd-icon"
            title="为所选镜头添加配音"
            aria-label="添加配音"
            disabled={!primary || busy}
            onClick={() => addSound(true)}
          >
            <Mic size={16} />
          </button>
          <button
            className="vd-icon"
            title="添加配乐"
            aria-label="添加配乐"
            disabled={busy}
            onClick={() => addSound(false)}
          >
            <Music2 size={16} />
          </button>
          <button
            className="vd-icon"
            title="字幕校对"
            aria-label="字幕校对"
            aria-pressed={transcriptOpen}
            onClick={toggleTranscript}
          >
            <Captions size={17} />
          </button>
          <div className="vtl-zoom">
            <button
              className="vd-icon"
              title="缩小时间线 (-)"
              aria-label="缩小时间线"
              aria-keyshortcuts="-"
              disabled={zoom <= view.floor}
              onClick={view.zoomOut}
            >
              <Minus size={16} />
            </button>
            <input
              type="range"
              aria-label="时间线缩放"
              title="以播放头为中心缩放 (- / +)"
              min={Math.log(view.floor)}
              max={Math.log(view.ceiling)}
              value={Math.log(zoom)}
              step="any"
              aria-valuetext={zoom.toFixed(zoom < 1 ? 2 : 1) + " 像素/秒"}
              onChange={(e) => view.setZoom(Math.exp(e.target.valueAsNumber))}
            />
            <button
              className="vd-icon"
              title="放大时间线 (+)"
              aria-label="放大时间线"
              aria-keyshortcuts="+"
              disabled={zoom >= view.ceiling}
              onClick={view.zoomIn}
            >
              <Plus size={16} />
            </button>
            <button
              className="vd-icon"
              title="适配整集 (反斜杠)"
              aria-label="适配整集"
              aria-pressed={view.fitted}
              onClick={view.fitAll}
            >
              <Scan size={17} />
            </button>
          </div>
        </div>
      </div>
      <div className="vtl-body">
        <div className="vtl-labels" style={{ paddingBottom: view.bar }}>
          <div title={"工程帧率 " + project.settings.fps}>{Number((1e6 / frame).toFixed(3))} fps</div>
          <div>
            {isTauriEnv() || sample || localVideo ? (
              <button
                className="vd-icon"
                title="胶片模式 · 可见短视频多帧预览"
                aria-label="胶片模式"
                aria-pressed={film ?? sample}
                onClick={() => setFilm(!(film ?? sample))}
              >
                <Film size={15} />
              </button>
            ) : (
              <span title="主画面" aria-label="主画面">
                <Video size={17} />
              </span>
            )}
          </div>
          <div className="vtl-voice-label" title="配音" aria-label="配音">
            <Mic size={16} />
          </div>
          <MusicRail {...music} />
          <div className="vtl-text-label" title="字幕" aria-label="字幕">
            <Captions size={16} />
          </div>
        </div>
        <div className="vtl-content">
          <div
            ref={view.scroll}
            className="vtl-scroll"
            tabIndex={-1}
            onPointerDownCapture={gesture.onPointerDownCapture}
            onClickCapture={gesture.onClickCapture}
          >
            <div className="vtl-grid" style={{ width: view.contentWidth + extension }}>
              <TimelineRuler {...{ shots, view, gesture, review, pending, span }} />
              <TimelineTracks
                {...{ shots, view, gesture, span, selected, primary, pick, menu, hasVoice }}
                film={film}
              >
                <TimelineMusic {...music} {...{ shots, view, gesture }} />
              </TimelineTracks>
              <TimelinePlayhead view={view} />
              {guide != null && (
                <div aria-hidden className="vtl-guide" style={{ left: LEAD + px(guide) }} />
              )}
            </div>
          </div>
          {drag && <TimelineFeedback view={view} drag={drag} total={total} />}
        </div>
      </div>
      {at && <LibraryMenu label="所选镜头操作" at={at} actions={actions} close={() => setAt(null)} />}
    </section>
  );
}
