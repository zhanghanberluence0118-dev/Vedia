import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, X } from "lucide-react";
import { errorMessage, isTauriEnv, pickAndProbeMedia } from "../lib/api";
import { browserRenderSize, planBrowserRender, type BrowserRenderPlan } from "../lib/browserRenderPlan";
import {
  type BrowserFormat,
  type Deliver,
  type DeliveryFormat,
  formats,
  videoOutput,
} from "../lib/delivery";
import type { ReviewItem } from "../lib/director";
import { offlineIds } from "../lib/projectMedia";
import { replacementFor } from "../lib/mediaManager";
import { EXPORT_PRESETS, presetSize } from "../lib/presets";
import { type Issue, requiredSourceLength, reviewEpisode } from "../lib/review";
import { formatTimecode, frameUs } from "../lib/time";
import { episodeLength, markedBounds } from "../lib/transport";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import { DeliveryIssues } from "./DeliveryIssues";
import { DeliveryPreview } from "./DeliveryPreview";
import { Modal } from "./Modal";
import "../styles/delivery.css";

type Props = {
  cancel: () => void;
  format: DeliveryFormat;
  proceed: Deliver;
  inspect: (item: ReviewItem) => void;
};

function useMediaCheck(project: Project) {
  const [checked, setChecked] = useState<{ source: Project; missing: Set<string> }>();
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const current = useRef(true);
  useEffect(() => {
    let active = true;
    current.current = true;
    setError("");
    const check = isTauriEnv()
      ? invoke<string[]>("missing_assets", { project })
      : Promise.resolve(offlineIds(project));
    check
      .then((ids) => {
        if (active) setChecked({ source: project, missing: new Set(ids) });
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
      current.current = false;
    };
  }, [project]);

  async function relink(id: string) {
    const asset = project.assets.find((a) => a.id === id);
    if (!asset || working) return;
    setWorking(true);
    setError("");
    try {
      const [file] = await pickAndProbeMedia(asset.kind === "audio" ? "audio" : "video", false);
      const state = useWorkbenchStore.getState();
      if (!file || !current.current || state.project !== project) return;
      const replacement = replacementFor(asset, file);
      if (replacement.kind !== asset.kind) throw new Error("请选择与原素材相同类型的文件。");
      if (asset.has_audio && !replacement.has_audio) throw new Error("候选文件缺少必需的音轨。");
      const end = requiredSourceLength(project, id);
      if (replacement.duration_us < end)
        throw new Error("新素材太短，至少需要 " + (end / 1e6).toFixed(3) + " 秒才能保留裁剪。");
      state.relinkAsset(id, replacement);
    } catch (err) {
      if (current.current) setError(errorMessage(err));
    } finally {
      if (current.current) setWorking(false);
    }
  }
  return { working, error, relink, missing: checked?.source === project ? checked.missing : null };
}

// A capability answer belongs only to the exact range, resolution and
// soundtrack that were checked. Never let an old test unlock a new encode.
function useMp4Check(plan?: BrowserRenderPlan) {
  const [result, setResult] = useState<{ plan: BrowserRenderPlan; error: string }>();
  useEffect(() => {
    if (!plan) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    async function check(proposed: BrowserRenderPlan) {
      try {
        const { checkBrowserMp4 } = await import("../lib/browserRender");
        if (signal.aborted) return;
        const support = await checkBrowserMp4(proposed, signal);
        if (!signal.aborted)
          setResult({ plan: proposed, error: support.supported ? "" : support.reason });
      } catch (error) {
        if (!signal.aborted)
          setResult({ plan: proposed, error: "无法检查 MP4 支持情况。" + errorMessage(error) });
      }
    }
    void check(plan);
    return () => controller.abort();
  }, [plan]);
  return {
    checking: !!plan && result?.plan !== plan,
    error: result && result.plan === plan ? result.error : "",
  };
}

const subtitleHelp = "字幕与视频一起下载为 ZIP，解压后同名放置。";

export default function ExportReview({ format, inspect, cancel, proceed }: Props) {
  const project = useWorkbenchStore((s) => s.project);
  const preferred = useWorkbenchStore((s) => s.selectedShotId);
  const marks = useWorkbenchStore((s) => s.marks);
  const { missing, working, error, relink } = useMediaCheck(project);
  const browser = format === "webm";
  const video = browser || format === "mp4";
  const [container, setContainer] = useState<BrowserFormat>("webm");
  const mp4 = browser && container === "mp4";
  const [selection, selectRange] = useState(false);
  const [size, setSize] = useState(0);
  const [preset, setPreset] = useState("project");
  const high = browser && size === 1920;
  const maxEdge = high ? 1920 : 1280;
  // Keep the source dimensions intact on the high preset. The renderer
  // fits to the 1080p frame once, including portrait and nonstandard crops.
  const resize = high ? 0 : size;
  const [subtitle, includeSubtitle] = useState<boolean>();
  const shots = assembleEpisode(project);
  const total = episodeLength(shots);
  const bounds = useMemo(() => markedBounds(marks, total), [marks, total]);
  const range = video && selection && bounds ? bounds : undefined;
  const from = range?.startUs ?? 0;
  const to = range?.endUs ?? total;
  const visible = useMemo(
    () =>
      range
        ? shots.filter((s) => s.timeline_start_us < to && s.timeline_start_us + s.duration_us > from)
        : shots,
    [range, shots, to, from],
  );
  const captions = visible.some((shot) => shot.subtitle_enabled && shot.dialogue_text.trim());
  const dialogue = visible.some((shot) => shot.dialogue_text.trim());
  const attach = video && (subtitle ?? (!browser && captions)) && dialogue;
  const captionMode = attach ? (captions ? "enabled" : "all") : "none";
  const output = useMemo(
    () => (video ? videoOutput(project, resize, browser, captionMode) : project),
    [project, resize, browser, video, captionMode],
  );
  const web = useMemo(() => {
    if (!browser) return {};
    let dimensions;
    let offerHigh = false;
    try {
      dimensions = browserRenderSize(output.settings, maxEdge);
      const full = browserRenderSize(project.settings, 1920);
      offerHigh = Math.max(full.width, full.height) > 1280;
      return { plan: planBrowserRender(output, range, maxEdge), offerHigh };
    } catch (error) {
      return { dimensions, offerHigh, error: errorMessage(error) };
    }
  }, [browser, output, range, maxEdge, project.settings]);
  const issues = useMemo(
    () => (missing ? reviewEpisode(output, missing, range, video, !video || attach) : []),
    [output, missing, range, video, attach],
  );
  const support = useMp4Check(mp4 ? web.plan : undefined);
  const blocked =
    !missing ||
    working ||
    !!web.error ||
    support.checking ||
    !!support.error ||
    issues.some((i) => i.blocking);
  const { width, height, fps } = project.settings;
  const rate = Number((1e6 / frameUs(fps)).toFixed(3));
  const dimensions = web.plan ?? web.dimensions ?? output.settings;
  const episode = project.episodes.find((e) => e.id === project.active_episode_id);
  const sizes = browser
    ? [960, 640].filter((s) => s < Math.max(width, height))
    : [720, 540].filter((s) => s < Math.min(width, height));
  const close = () => {
    if (!working) cancel();
  };
  function visit(issue: Issue) {
    if (issue.review) {
      cancel();
      inspect(issue.review);
    } else if (issue.missingId) {
      void relink(issue.missingId);
    } else if (issue.shotId) {
      useWorkbenchStore.getState().selectShot(issue.shotId);
      cancel();
    }
  }
  return (
    <Modal label="出片检查" close={close} className="delivery">
      <header>
        <h2>
          导出{format === "jianying" ? "" : " "}
          {formats[browser ? container : format]}
        </h2>
        <button className="vd-icon" aria-label="关闭出片检查" disabled={working} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="delivery-content">
        <div className="delivery-setup">
          <DeliveryPreview shots={visible} preferred={preferred} from={from} to={to} />
          <div className="delivery-options">
            <div>
              <h3 title={project.name}>{project.name.trim() || "未命名工程"}</h3>
              <p className="delivery-meta">
                <span>{episode?.title}</span>
                {visible.length} 镜<span>·</span>
                <time>{formatTimecode(to - from)}</time>
              </p>
            </div>
            {video ? (
              <>
                {browser && (
                  <div className="delivery-field">
                    <span>格式</span>
                    <div role="radiogroup" aria-label="视频格式" className="delivery-ranges">
                      {(["webm", "mp4"] as const).map((value) => (
                        <label key={value}>
                          <input
                            type="radio"
                            name="container"
                            checked={container === value}
                            onChange={() => setContainer(value)}
                          />
                          {formats[value]}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                <div className="delivery-field">
                  <span>范围</span>
                  <div role="radiogroup" aria-label="导出范围" className="delivery-ranges">
                    <label>
                      <input
                        type="radio"
                        name="range"
                        checked={!range}
                        onChange={() => selectRange(false)}
                      />
                      整集
                    </label>
                    <label title={bounds ? "按时间线入点和出点导出" : "请先用 I 和 O 标记导出范围"}>
                      <input
                        type="radio"
                        name="range"
                        disabled={!bounds}
                        checked={!!range}
                        onChange={() => selectRange(true)}
                      />
                      标记区间
                    </label>
                  </div>
                </div>
                {range && (
                  <p className="delivery-note">
                    <time>
                      {formatTimecode(from)} – {formatTimecode(to)}
                    </time>
                  </p>
                )}
                <div className="delivery-field">
                  <span>平台预设</span>
                  <div className="delivery-size">
                    <select
                      value={preset}
                      onChange={(e) => {
                        const next = e.target.value;
                        setPreset(next);
                        setSize(presetSize(project, next, browser));
                      }}
                      aria-label="导出预设"
                    >
                      {EXPORT_PRESETS.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} aria-hidden />
                  </div>
                  <output aria-label="预设说明">
                    {EXPORT_PRESETS.find((item) => item.id === preset)?.platforms}
                  </output>
                </div>
                <div className="delivery-field">
                  <span>尺寸</span>
                  <div className="delivery-size">
                    <select
                      value={size}
                      onChange={(e) => {
                        setPreset("project");
                        setSize(+e.target.value);
                      }}
                      aria-label="输出尺寸"
                    >
                      {web.offerHigh && <option value={1920}>高清</option>}
                      <option value={0}>
                        {browser && Math.max(width, height) > 1280 ? "长边 1280" : "工程原尺寸"}
                      </option>
                      {sizes.map((s) => (
                        <option key={s} value={s}>
                          {browser ? "长边" : "短边"} {s}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={13} aria-hidden />
                  </div>
                  <output aria-label="像素尺寸">
                    {dimensions.width} × {dimensions.height}
                  </output>
                </div>
                <div className="delivery-field">
                  <span>响度</span>
                  <div className="delivery-size">
                    <select
                      aria-label="导出响度"
                      value={project.settings.loudness_lufs ?? ""}
                      onChange={(e) =>
                        useWorkbenchStore.getState().updateProjectMeta({
                          loudness_lufs: e.target.value ? (Number(e.target.value) as -14 | -16) : null,
                        })
                      }
                    >
                      <option value="">关闭</option>
                      <option value="-14">−14 LUFS</option>
                      <option value="-16">−16 LUFS</option>
                    </select>
                    <ChevronDown size={13} aria-hidden />
                  </div>
                </div>
                <label className="delivery-caption">
                  <input
                    type="checkbox"
                    aria-label="烧录字幕"
                    checked={!!project.settings.burn_subtitles}
                    onChange={(e) =>
                      useWorkbenchStore.getState().updateProjectMeta({ burn_subtitles: e.target.checked })
                    }
                  />
                  烧录字幕
                  <span>默认仍附带 SRT</span>
                </label>
                <label className="delivery-caption">
                  <input
                    type="checkbox"
                    disabled={!dialogue}
                    aria-label="附带 SRT 字幕"
                    checked={attach}
                    onChange={(e) => includeSubtitle(e.target.checked)}
                  />
                  附带 SRT 字幕
                  <span>
                    {!dialogue
                      ? "当前范围无台词"
                      : !captions
                        ? "全部台词"
                        : browser
                          ? "ZIP"
                          : "按工程设置"}
                  </span>
                </label>
                {attach && (browser || !captions) && (
                  <p className="delivery-note">
                    {browser ? subtitleHelp : "仅本次导出包含全部台词。"}{" "}
                  </p>
                )}
              </>
            ) : (
              <p className="delivery-handoff">
                {format === "fcpxml"
                  ? "在 Final Cut Pro 中导入 XML，继续调整画面、配音和配乐。"
                  : "在剪映专业版中打开草稿，继续调整画面、声音和字幕。"}
                请保留原始素材的位置。
              </p>
            )}
          </div>
        </div>
        <div className="delivery-spec">
          <span>{rate} fps</span>
          {video && <span>{browser && !mp4 ? "VP8" : "H.264"}</span>}
          {video && (
            <span>{web.plan?.hasAudio === false ? "无音轨" : browser && !mp4 ? "Opus" : "AAC"}</span>
          )}
          {web.plan && <span>{web.plan.frames} 帧</span>}
          {browser && (
            <span className="delivery-limit">{high ? "最多 20 秒 · 600 帧" : "单次最长 60 秒"}</span>
          )}
        </div>
        {support.checking && <p role="status">正在检查此设备的 MP4 编码能力…</p>}
        {support.error && (
          <div className="delivery-unsupported" role="alert">
            <span>{support.error}</span>
            <button className="vd-button" onClick={() => setContainer("webm")}>
              改用 WebM
            </button>
          </div>
        )}
        {(error || web.error) && <p role="alert">{error || web.error}</p>}
        {!missing && !error && <p role="status">正在核对本地素材…</p>}
        {missing && (!blocked || issues.length > 0) && (
          <DeliveryIssues issues={issues} working={working} visit={visit} />
        )}
      </div>
      <footer>
        <button autoFocus className="vd-button" disabled={working} onClick={cancel}>
          返回剪辑
        </button>
        <button
          className="vd-button is-primary"
          disabled={blocked}
          onClick={() => {
            if (!blocked)
              proceed(output, range, attach, browser ? { format: container, maxEdge } : undefined);
          }}
        >
          {working || support.checking || (!missing && !error)
            ? "正在核对…"
            : web.error || support.error || (!missing && error)
              ? "暂时无法导出"
              : blocked
                ? "请先处理缺失项"
                : issues.length
                  ? "仍然导出"
                  : "继续导出"}
        </button>
      </footer>
    </Modal>
  );
}
