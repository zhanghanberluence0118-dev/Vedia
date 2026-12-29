import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type SyntheticEvent,
} from "react";
import { Aperture, CircleAlert, FileVideo, Film, ImagePlus, LoaderCircle, Plus } from "lucide-react";
import { errorMessage, pickAndProbeMedia } from "../lib/api";
import { runWorkbenchCommand } from "../lib/commands";
import { videoPosition } from "../lib/monitor";
import type { usePreviewMedia } from "../lib/preview";
import { frameUs } from "../lib/time";
import { assembleEpisode, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { ShotStill } from "./ShotReel";
import { syncMedia } from "./AudioClip";

type Preview = ReturnType<typeof usePreviewMedia>;
type Shot = AssembledShot;
export type ViewScale = 1 | 2 | 4;

async function addPicture(shot: Shot) {
  const before = useStore.getState();
  if (before.busyLabel) return;
  before.setIsPlaying(false);
  before.setBusy("正在读取画面…");
  try {
    const assets = await pickAndProbeMedia("video");
    if (!assets.length) return;
    const current = useStore.getState();
    if (
      current.project.id !== before.project.id ||
      !assembleEpisode(current.project).some((s) => s.shot_id === shot.shot_id)
    ) {
      before.showToast("info", "目标镜头已变化，未添加画面。");
      return;
    }
    current.attachAssetsToShot(shot.shot_id, "picture", assets);
    current.selectShot(shot.shot_id);
  } catch (err) {
    before.showToast("error", errorMessage(err));
  } finally {
    before.setBusy(null);
  }
}

function EmptyFrame({ shot, example }: { shot: Shot | null; example: boolean }) {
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
          <button className="vd-button" disabled={busy} onClick={() => void addPicture(shot)}>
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
      {example && (
        <div className="viewer-onboard">
          <button
            className="viewer-try"
            disabled={busy}
            onClick={() => runWorkbenchCommand("import-script")}
          >
            <Film size={15} />
            批量导分镜
          </button>
          <button
            disabled={busy}
            className="viewer-try"
            aria-label="打开示例《末班车》"
            onClick={() => runWorkbenchCommand("project-example")}
          >
            <FileVideo size={15} />
            <span>试剪《末班车》</span>
          </button>
          <button
            disabled={busy}
            className="viewer-try"
            aria-label="打开示例《晚潮》"
            onClick={() => runWorkbenchCommand("project-tide")}
          >
            <ImagePlus size={15} />
            <span>试剪《晚潮》</span>
          </button>
        </div>
      )}
    </div>
  );
}

function PictureVideo({
  url,
  shot,
  gain,
  fail,
  ready,
}: {
  url: string;
  shot: Shot;
  gain: number;
  fail: (e: SyntheticEvent<HTMLVideoElement>) => void;
  ready: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const fps = useStore((s) => s.project.settings.fps);
  const frame = frameUs(fps);
  const volume = shot.picture_take?.muted ? 0 : gain * (shot.picture_take?.volume ?? 1);
  function sync() {
    const el = ref.current;
    const state = useStore.getState();
    if (!el || el.readyState === 0 || el.error) return;
    syncMedia(
      el,
      videoPosition(shot, state.playheadUs, frame),
      state.isPlaying,
      volume,
      state.playbackRate,
    );
  }
  useLayoutEffect(() => {
    sync();
    return useStore.subscribe((s, prev) => {
      if (
        s.project !== prev.project ||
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
    <video
      ref={ref}
      src={url}
      playsInline
      aria-label={shot.title + " · 节目画面"}
      onError={fail}
      onLoadedMetadata={(e) => {
        if (!e.currentTarget.videoWidth) fail(e);
        else sync();
      }}
      onLoadedData={ready}
      disablePictureInPicture
    />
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
  gain: number;
  scale: ViewScale;
  guides: boolean;
  grid: boolean;
  captions: boolean;
  large: () => void;
}) {
  const settings = useStore((s) => s.project.settings);
  const example = useStore((s) => !s.project.assets.length);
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
          {preview.url && shot ? (
            shot.picture_asset?.kind === "image" ? (
              <img
                src={preview.url}
                onLoad={() => setFailed(null)}
                onError={fail}
                alt={shot.title}
                draggable={false}
              />
            ) : (
              <PictureVideo
                shot={shot}
                url={preview.url}
                gain={gain}
                fail={fail}
                ready={() => setFailed(null)}
              />
            )
          ) : (
            !broken && <EmptyFrame shot={shot} example={example} />
          )}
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
