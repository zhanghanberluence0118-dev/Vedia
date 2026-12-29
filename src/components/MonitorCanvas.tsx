import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type SyntheticEvent,
} from "react";
import {
  Aperture,
  CircleAlert,
  FileSpreadsheet,
  Grid2X2,
  Film,
  ImagePlus,
  LoaderCircle,
  Plus,
} from "lucide-react";
import { usePreviewVideoRef } from "../lib/browserMediaVideo";
import { importShotMedia } from "../lib/drop";
import { runWorkbenchCommand } from "../lib/commands";
import { videoPosition } from "../lib/monitor";
import type { usePreviewMedia } from "../lib/preview";
import { isStarter } from "../lib/formats";
import { frameUs } from "../lib/time";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { ExampleCovers } from "./ExampleCovers";
import { ShotStill } from "./ShotReel";
import { clearIdleMedia, syncMedia } from "./AudioClip";
import { ProgramCutFrame } from "./ProgramCutFrame";

type Preview = ReturnType<typeof usePreviewMedia>;
type Shot = AssembledShot;
export type ViewScale = 1 | 2 | 4;

function StartFrame({ shot }: { shot: Shot }) {
  const busy = useStore((s) => !!s.busyLabel);
  return (
    <div className="viewer-starter">
      <div>
        <button
          className="vd-button is-primary"
          disabled={busy}
          onClick={() => void importShotMedia(shot.shot_id, "picture", true)}
        >
          <Plus size={17} />
          导入画面
        </button>
        <p>或将视频和图片拖到这里</p>
        <div className="starter-methods">
          <button disabled={busy} onClick={() => runWorkbenchCommand("import-script")}>
            <FileSpreadsheet size={15} />
            批量导分镜
          </button>
          <button disabled={busy} onClick={() => runWorkbenchCommand("import-board")}>
            <Grid2X2 size={15} />
            拆分分镜图
          </button>
        </div>
        <div className="starter-films">
          <h3>试剪样片</h3>
          <ExampleCovers
            welcome
            open={(id) => runWorkbenchCommand(id === "late-tide" ? "project-tide" : "project-example")}
            disabled={busy}
          />
        </div>
      </div>
    </div>
  );
}

function EmptyFrame({ shot }: { shot: Shot | null }) {
  const busy = useStore((s) => !!s.busyLabel);
  const playing = useStore((s) => s.isPlaying);
  const ep = useStore((s) => s.project.episodes.find((ep) => ep.id === s.project.active_episode_id));
  function addFirstShot() {
    const state = useStore.getState();
    if (!ep?.scenes.length) state.addScene();
    else state.addShot(ep.scenes[0].id);
  }
  if (playing) return null;
  return (
    <div className="viewer-empty">
      {shot ? (
        <>
          <ImagePlus size={30} strokeWidth={1.5} aria-hidden="true" />
          <button
            className="vd-button"
            disabled={busy}
            onClick={() => void importShotMedia(shot.shot_id, "picture", true)}
          >
            <Plus size={15} />
            导入画面
          </button>
          <p>或拖入视频和图片</p>
        </>
      ) : (
        <>
          <Film size={30} aria-hidden="true" />
          <button className="vd-button" disabled={busy} onClick={addFirstShot}>
            <Plus size={15} />
            添加镜头
          </button>
        </>
      )}
    </div>
  );
}

function PictureVideo({
  next,
  url,
  shot,
  gain,
  fail,
  ready,
}: {
  next?: Shot;
  url: string | null;
  shot: Shot;
  gain: number;
  fail: (e: SyntheticEvent<HTMLVideoElement>) => void;
  ready: () => void;
}) {
  const ref = usePreviewVideoRef(url);
  const fps = useStore((s) => s.project.settings.fps);
  const frame = frameUs(fps);
  const volume = shot.picture_take?.muted ? 0 : gain * (shot.picture_take?.volume ?? 1);
  function sync() {
    const el = ref.current;
    const state = useStore.getState();
    if (!url || !el || el.readyState === 0 || el.error) return;
    syncMedia(
      el,
      videoPosition(shot, state.playheadUs, frame),
      state.isPlaying,
      volume,
      state.playbackRate,
    );
  }
  useLayoutEffect(() => {
    if (!url) {
      if (ref.current) clearIdleMedia(ref.current);
      return;
    }
    // An edit and a seek can arrive before React has replaced this binding.
    // Comparing consecutive notifications would let the second one seek
    // with the old trim, which can leave Chromium stuck in "seeking".
    const project = useStore.getState().project;
    sync();
    return useStore.subscribe((s, prev) => {
      if (
        s.project !== project ||
        (s.playheadUs === prev.playheadUs &&
          s.isPlaying === prev.isPlaying &&
          s.playbackRate === prev.playbackRate)
      )
        return;
      // A change of shot replaces this binding before paint. Don't seek the
      // outgoing decoder while React is preparing the incoming one.
      if (
        s.playheadUs < shot.timeline_start_us ||
        s.playheadUs > shot.timeline_start_us + shot.duration_us
      )
        return;
      sync();
    });
  }, [shot, url, frame, volume]);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      el?.pause();
    };
  }, []);
  return (
    <>
      <video
        ref={ref}
        preload={url?.startsWith("blob:") ? "metadata" : undefined}
        src={url ?? undefined}
        style={url ? undefined : { display: "none" }}
        playsInline
        aria-label={url ? shot.title + " · 节目画面" : undefined}
        onError={url ? fail : undefined}
        onLoadedMetadata={(e) => {
          if (!url || e.currentTarget.getAttribute("src") !== url) return;
          if (!e.currentTarget.videoWidth) fail(e);
          else sync();
        }}
        onLoadedData={ready}
        disablePictureInPicture
      />
      {url?.startsWith("blob:") && <ProgramCutFrame player={ref} shot={shot} url={url} next={next} />}
    </>
  );
}

type Offset = { x: number; y: number };
const centered: Offset = { x: 0, y: 0 };

function viewport(value: number) {
  return Math.max(-1, Math.min(1, value));
}

function Neighbor({ shot, previous = false }: { shot: Shot; previous?: boolean }) {
  const name = (previous ? "上一镜" : "下一镜") + " · " + shot.title;
  return (
    <button
      className="viewer-neighbor"
      data-place={previous ? "before" : "after"}
      title={name}
      aria-label={name}
      onClick={() => useStore.getState().selectShot(shot.shot_id, true)}
    >
      <ShotStill shot={shot} />
      <span>{shot.title}</span>
    </button>
  );
}

export function MonitorCanvas({
  shot,
  adjacent,
  preview,
  reserveVideo,
  next,
  gain,
  scale,
  guides,
  grid,
  captions,
  large,
}: {
  shot: Shot | null;
  adjacent?: { previous?: Shot; next?: Shot };
  preview: Preview;
  reserveVideo: boolean;
  next?: Shot;
  gain: number;
  scale: ViewScale;
  guides: boolean;
  grid: boolean;
  captions: boolean;
  large: () => void;
}) {
  const settings = useStore((s) => s.project.settings);
  const starter = useStore((s) => !s.isPlaying && isStarter(s.project)) && !!shot && !grid && !guides;
  const ratio = Math.max(0.1, Math.min(10, settings.width / settings.height || 1));
  const [failed, setFailed] = useState<string | null>(null);
  const [pan, move] = useState<Offset>(centered);
  const drag = useRef<{ id: number; start: Offset; origin: Offset } | null>(null);
  const canPan = scale > 1 && !!preview.url;
  useLayoutEffect(() => {
    move(centered);
    drag.current = null;
  }, [scale, ratio]);
  useLayoutEffect(() => {
    setFailed(null);
  }, [preview.url]);
  function down(e: PointerEvent<HTMLDivElement>) {
    if (!canPan || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, start: { x: e.clientX, y: e.clientY }, origin: pan };
  }
  function position(e: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (state?.id !== e.pointerId) return;
    const { width, height } = e.currentTarget.getBoundingClientRect();
    move({
      x: viewport(state.origin.x + ((e.clientX - state.start.x) * 2) / (width * (scale - 1))),
      y: viewport(state.origin.y + ((e.clientY - state.start.y) * 2) / (height * (scale - 1))),
    });
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== e.pointerId) return;
    if (e.type === "pointercancel") move(drag.current.origin);
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  }
  function fail(e: SyntheticEvent<HTMLVideoElement | HTMLImageElement>) {
    const el = e.currentTarget;
    if (
      (el instanceof HTMLMediaElement && el.error?.code === 1) ||
      el.getAttribute("src") !== preview.url ||
      (el.currentSrc && el.currentSrc !== el.src)
    )
      return;
    setFailed(preview.url);
    useStore.getState().setIsPlaying(false);
    preview.onError(e);
  }
  const broken = !!shot?.picture_asset && (!preview.url || failed === preview.url);
  const videoUrl = shot?.picture_asset?.kind === "video" ? preview.url : null;
  const offset = (scale - 1) * 50;
  const style = { "--viewer-ratio": ratio } as CSSProperties;
  return (
    <div
      className="viewer-bounds"
      data-neighbors={!!(adjacent?.previous || adjacent?.next) || undefined}
      style={style}
    >
      {adjacent?.previous && <Neighbor shot={adjacent.previous} previous />}
      {adjacent?.next && <Neighbor shot={adjacent.next} />}
      <div
        className="viewer-canvas"
        data-start={starter || undefined}
        data-empty-caption={
          (!preview.url && captions && shot?.subtitle_enabled && !!shot.dialogue_text.trim()) ||
          undefined
        }
        data-shot-drop={shot?.shot_id}
        data-scale={canPan ? scale : 1}
        onPointerDown={down}
        onPointerMove={position}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          if (canPan) move(centered);
          else large();
        }}
      >
        <div
          className="viewer-content"
          style={
            canPan
              ? {
                  transform:
                    "translate(" + pan.x * offset + "%," + pan.y * offset + "%) scale(" + scale + ")",
                }
              : undefined
          }
        >
          {/* Keep one user-started player across stills and gaps. An empty
              player has no source and consumes no decoder. */}
          {shot && (videoUrl || reserveVideo) && (
            <PictureVideo
              next={next}
              shot={shot}
              url={videoUrl}
              gain={gain}
              fail={fail}
              ready={() => setFailed(null)}
            />
          )}
          {preview.url && shot
            ? shot.picture_asset?.kind === "image" && (
                <img
                  src={preview.url}
                  onLoad={() => setFailed(null)}
                  onError={fail}
                  alt={shot.title}
                  draggable={false}
                />
              )
            : !broken && (starter && shot ? <StartFrame shot={shot} /> : <EmptyFrame shot={shot} />)}
        </div>
        {!broken && (
          <>
            {grid && <div className="viewer-thirds" aria-label="三分构图参考线" />}
            {guides && <div className="viewer-safe" aria-label="安全框" />}
            {captions && shot?.subtitle_enabled && shot.dialogue_text.trim() && (
              <div className="viewer-captions">
                <span>{shot.dialogue_text}</span>
              </div>
            )}
          </>
        )}
        {broken && (
          <div className="viewer-unavailable" role="status">
            {preview.status === "preparing" ? (
              <LoaderCircle size={22} className="animate-spin" />
            ) : (
              <CircleAlert size={22} />
            )}
            <p>{preview.message || "画面无法预览，请检查素材。"}</p>
            {preview.canPrepare && (
              <button
                className="vd-button"
                onClick={() =>
                  preview.status === "preparing" ? preview.useOriginal() : void preview.prepare()
                }
              >
                <Aperture size={14} />
                {preview.status === "preparing" ? "取消" : "重试轻量预览"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
