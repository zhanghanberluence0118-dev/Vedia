import {
  Aperture,
  Captions,
  Copy,
  Check,
  ChevronDown,
  Expand,
  Frame,
  Grid3X3,
  ImageDown,
  LoaderCircle,
  LocateFixed,
  Scan,
  ZoomIn,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkbenchCommands } from "../lib/commands";
import { monitorGain, type Bus } from "../lib/audio";
import { usePreviewMedia } from "../lib/preview";
import { episodeLength } from "../lib/transport";
import { shotAt } from "../lib/timeline";
import { canCopyPng } from "../lib/picturePaste";
import { copyCurrentFrame, copyFrameProblem, exportCurrentFrame, stillProblem } from "../lib/still";
import { assembleEpisode, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import type { AssembledShot } from "../types/vedia";
import { ProgramAudio } from "./AudioClip";
import { LibraryMenu, menuBelow, type MenuAction, type MenuPosition } from "./LibraryControls";
import { Mixer } from "./Mixer";
import { MonitorCanvas, type ViewScale } from "./MonitorCanvas";
import { MonitorTransport } from "./MonitorTransport";
import { useProgramClock } from "./useProgramClock";
import { useCinema } from "./useCinema";
import "../styles/viewer.css";

function ShotTitle({ shot, locate }: { shot: AssembledShot | null; locate: () => void }) {
  if (!shot) return <span className="viewer-title">节目监视器</span>;
  const address = [shot.scene_number, shot.shot_number]
    .map((n) => String(n).padStart(2, "0"))
    .join(" / ");
  return (
    <button
      className="viewer-title"
      onClick={locate}
      title={"在分镜列表中定位「" + shot.title + "」"}
      aria-label="定位正在预览的镜头"
    >
      <LocateFixed size={14} />
      <span className="viewer-address">{address}</span>
      <strong>{shot.title || "未命名镜头"}</strong>
      {shot.picture_take && <span className="viewer-take">{shot.picture_take.label}</span>}
    </button>
  );
}

export function PreviewStage({
  revealShot,
  review,
  fullTimeline,
}: {
  revealShot: () => void;
  review: boolean;
  fullTimeline: boolean;
}) {
  const project = useStore((s) => s.project);
  const documentSerial = useStore((s) => s.documentSerial);
  const episode =
    project.episodes.find((ep) => ep.id === project.active_episode_id) ?? project.episodes[0];
  const shots = assembleEpisode(project);
  const total = episodeLength(shots);
  const index = useStore((s) => shotAt(shots, s.playheadUs));
  const shot = shots[index] ?? null;
  const playing = useProgramClock(total);
  const busy = useStore((s) => !!s.busyLabel);
  const hasVideo = useMemo(() => shots.some((s) => s.picture_asset?.kind === "video"), [shots]);
  const preview = usePreviewMedia(shot?.picture_asset);
  const stage = useRef<HTMLElement>(null);
  const { cinema, idle, toggle, wake } = useCinema(stage, playing);
  const [scale, zoom] = useState<ViewScale>(1);
  const [guides, setGuides] = useState(false);
  const [grid, setGrid] = useState(false);
  const [captions, setCaptions] = useState(true);
  const [menu, showMenu] = useState<MenuPosition | null>(null);
  const [solo, setSolo] = useState<Bus | null>(null);
  useEffect(() => {
    setSolo(null);
    zoom(1);
  }, [documentSerial, project.id, episode?.id]);
  const music = episode?.bgm_clips;
  const gain = useMemo(() => monitorGain(shots, music ?? [], total), [shots, music, total]);
  const channel = (bus: Bus) => (!solo || solo === bus ? gain : 0);
  const toggleGuides = () => setGuides((v) => !v);
  const toggleGrid = () => setGrid((v) => !v);
  const toggleCaptions = () => setCaptions((v) => !v);
  const selection = (value: ViewScale) => () => zoom(value);
  function locate() {
    if (!shot) return;
    useStore.getState().selectShot(shot.shot_id, false);
    revealShot();
  }
  useWorkbenchCommands({
    cinema: toggle,
    guides: toggleGuides,
    grid: toggleGrid,
    captions: toggleCaptions,
    "export-still": exportCurrentFrame,
    "copy-still": copyCurrentFrame,
    "context-loop": useStore.getState().toggleContextLoop,
    "original-preview": preview.useOriginal,
    "proxy-preview": () => {
      if (preview.canPrepare) void preview.prepare();
      else useStore.getState().showToast("info", "轻量预览适用于桌面版的本地视频。");
    },
  });
  const options: MenuAction[] = [
    { label: "适合窗口", icon: scale === 1 ? Check : Expand, run: selection(1) },
    {
      label: "放大至 2 倍",
      icon: scale === 2 ? Check : ZoomIn,
      run: selection(2),
      disabled: !preview.url,
    },
    {
      label: "放大至 4 倍",
      icon: scale === 4 ? Check : Scan,
      run: selection(4),
      disabled: !preview.url,
    },
    {
      label: grid ? "隐藏三分线" : "显示三分线",
      icon: grid ? Check : Grid3X3,
      run: toggleGrid,
      separator: true,
    },
    {
      label: captions ? "隐藏预览字幕" : "显示预览字幕",
      icon: captions ? Check : Captions,
      run: toggleCaptions,
    },
  ];
  const captionStyle = project.settings.subtitle_style ?? "default";
  options.push(
    {
      label: "字幕 · 默认描边",
      icon: captionStyle === "default" ? Check : Captions,
      run: () => useStore.getState().updateProjectMeta({ subtitle_style: "default" }),
    },
    {
      label: "字幕 · 竖屏大字描边",
      icon: captionStyle === "vertical_stroke" ? Check : Captions,
      run: () => useStore.getState().updateProjectMeta({ subtitle_style: "vertical_stroke" }),
    },
    {
      label: "字幕 · 电影底部细字",
      icon: captionStyle === "cinema_bottom" ? Check : Captions,
      run: () => useStore.getState().updateProjectMeta({ subtitle_style: "cinema_bottom" }),
    },
    {
      label: "字幕 · 高对比白底黑字",
      icon: captionStyle === "high_contrast" ? Check : Captions,
      run: () => useStore.getState().updateProjectMeta({ subtitle_style: "high_contrast" }),
    },
  );
  if (preview.canPrepare) {
    const original = preview.status === "proxy" || preview.status === "preparing";
    options.push({
      label:
        preview.status === "preparing"
          ? "取消准备预览"
          : preview.status === "proxy"
            ? "使用原片"
            : "生成轻量预览",
      icon: Aperture,
      separator: true,
      run: original ? preview.useOriginal : preview.prepare,
    });
  }

  const supportsCopy = canCopyPng();
  if (supportsCopy)
    options.push({
      label: "复制当前帧",
      icon: Copy,
      separator: true,
      run: copyCurrentFrame,
      disabled: busy || !!copyFrameProblem(project, shot),
    });
  options.push({
    label: "导出当前帧",
    hint: "PNG",
    icon: ImageDown,
    separator: !supportsCopy,
    run: exportCurrentFrame,
    disabled: busy || !!stillProblem(shot),
  });

  return (
    <section
      ref={stage}
      tabIndex={-1}
      aria-label="节目监视器"
      className="viewer-stage"
      data-cinema={cinema || undefined}
      data-timeline={fullTimeline || undefined}
      data-idle={(idle && !menu) || undefined}
      onPointerMove={wake}
      onPointerDown={wake}
      onFocus={wake}
      onKeyDown={wake}
    >
      <div
        className="viewer-heading"
        data-persistent={
          !!solo || preview.status === "preparing" || preview.status === "error" || undefined
        }
      >
        <ShotTitle shot={shot} locate={locate} />
        {!preview.canPrepare && preview.status === "proxy" && (
          <span className="viewer-proxy" title={preview.message}>
            兼容预览
          </span>
        )}
        {preview.canPrepare && preview.status !== "original" && (
          <button
            className="viewer-proxy"
            title={preview.message}
            aria-label={
              preview.status === "preparing"
                ? "取消轻量预览"
                : preview.status === "proxy"
                  ? "切回原片"
                  : "重试轻量预览"
            }
            data-status={preview.status}
            onClick={preview.status === "error" ? () => void preview.prepare() : preview.useOriginal}
          >
            {preview.status === "preparing" ? (
              <LoaderCircle size={14} className="animate-spin" />
            ) : (
              <Aperture size={14} />
            )}
            <span>
              {preview.status === "preparing"
                ? "准备中"
                : preview.status === "proxy"
                  ? "轻量预览"
                  : "预览失败"}
            </span>
          </button>
        )}
        <button
          className="viewer-options"
          aria-label="监视器视图"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => showMenu(menu ? null : menuBelow(e.currentTarget))}
        >
          <span>{scale === 1 || !preview.url ? "适合" : scale + "×"}</span>
          <ChevronDown size={12} />
        </button>
        <button
          className="vd-icon"
          title="安全框"
          aria-label="切换安全参考框"
          aria-pressed={guides}
          onClick={toggleGuides}
        >
          <Frame size={16} />
        </button>
        <Mixer
          shot={shot}
          music={music ?? []}
          totalUs={total}
          gain={gain}
          solo={solo}
          setSolo={setSolo}
        />
      </div>
      <MonitorCanvas
        adjacent={
          review && !cinema ? { previous: shots[index - 1], next: shots[index + 1] } : undefined
        }
        shot={shot}
        preview={preview}
        reserveVideo={playing && hasVideo}
        next={shots[index + 1]}
        gain={channel("picture")}
        scale={scale}
        grid={grid}
        captions={captions}
        guides={guides}
        large={toggle}
      />
      <MonitorTransport shots={shots} index={index} cinema={cinema} large={toggle} />
      <ProgramAudio
        shots={shots}
        clips={music}
        total={total}
        voiceGain={channel("voice")}
        musicGain={channel("music")}
      />
      {menu && (
        <LibraryMenu label="监视器视图" at={menu} actions={options} close={() => showMenu(null)} />
      )}
    </section>
  );
}
