import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, X } from "lucide-react";
import { SheetPreview } from "./SheetPreview";
import { Modal } from "./Modal";
import { assembleEpisode, useWorkbenchStore as store } from "../store/useWorkbenchStore";
import type { Project } from "../types/vedia";
import { errorMessage, isTauriEnv } from "../lib/api";
import { seekTo } from "../lib/monitor";
import { shortcutText } from "../lib/keys";
import {
  SheetFault,
  gridCapacity,
  pageCount,
  planSheet,
  sheetName,
  sheetRanges,
  type Sampling,
  type SheetPlan,
  type SheetScope,
} from "../lib/contactSheet";
import { addCaptions, renderGrid, saveSheet, type SheetImage } from "../lib/contactSheetImage";
import "../styles/contactSheet.css";

interface Props {
  project: Project;
  documentSerial: number;
  close: () => void;
}

type Plate = { plan: SheetPlan; image: SheetImage };
type Preview = Plate & { url: string; titled: boolean };
type Failure = { plan: SheetPlan; error: SheetFault; titled?: boolean };
const problem = (e: unknown) => (e instanceof SheetFault ? e : new SheetFault(errorMessage(e)));

function canCopyPng() {
  try {
    return (
      typeof navigator.clipboard?.write === "function" &&
      typeof ClipboardItem === "function" &&
      (typeof ClipboardItem.supports !== "function" || ClipboardItem.supports("image/png"))
    );
  } catch {
    return false;
  }
}

function usePreview(plan: SheetPlan | undefined, titled: boolean) {
  const [grid, setGrid] = useState<Plate>();
  const [view, setView] = useState<Preview>();
  const [failed, fail] = useState<Failure>();
  const [count, progress] = useState(0);
  const base = grid?.plan === plan ? grid : undefined;

  useEffect(() => {
    setGrid(undefined);
    fail(undefined);
    progress(0);
    if (!plan) return;
    const request = new AbortController();
    const { signal } = request;
    // A column picker can emit several changes in one gesture. Never
    // launch overlapping native jobs or keep stale downloads enabled.
    const start = window.setTimeout(() => {
      void renderGrid(plan, signal, (n) => {
        if (!signal.aborted) progress(n);
      })
        .then((image) => {
          if (!signal.aborted) setGrid({ plan, image });
        })
        .catch((e) => {
          if (!signal.aborted) fail({ plan, error: problem(e) });
        });
    }, 100);
    return () => {
      window.clearTimeout(start);
      request.abort();
    };
  }, [plan]);

  useEffect(() => {
    setView(undefined);
    if (!base) return;
    const request = new AbortController();
    const { signal } = request;
    let url: string | undefined;
    const img = new Image();
    async function preview(plate: Plate) {
      const { plan, image: raw } = plate;
      const image = titled ? await addCaptions(plan, raw, signal) : raw;
      if (signal.aborted) return;
      url = URL.createObjectURL(image.blob);
      img.src = url;
      await img.decode();
      if (signal.aborted) return;
      if (img.naturalWidth !== image.width || img.naturalHeight !== image.height)
        throw Error("预览尺寸有误，无法导出。");
      fail(undefined);
      setView({ plan, image, url, titled });
    }
    void preview(base).catch((e) => {
      if (!signal.aborted) fail({ plan: base.plan, titled, error: problem(e) });
    });
    return () => {
      request.abort();
      img.removeAttribute("src");
      if (url) URL.revokeObjectURL(url);
    };
  }, [base, titled]);
  const preview = view && view.plan === plan && view.titled === titled ? view : undefined;
  const error =
    failed && failed.plan === plan && (failed.titled === undefined || failed.titled === titled)
      ? failed.error
      : undefined;
  return { preview, error, count };
}

export default function ContactSheet({ project, documentSerial, close }: Props) {
  const live = store((s) => s.project === project && s.documentSerial === documentSerial);
  const selected = store((s) => s.selectedShotIds);
  const marks = store((s) => s.marks);
  const ranges = useMemo(
    () => sheetRanges(assembleEpisode(project), selected, marks),
    [project, selected, marks],
  );
  const [scope, select] = useState<SheetScope>(
    ranges.selection.length > 1 ? "selection" : ranges.marks.length ? "marks" : "episode",
  );
  const [columns, setColumns] = useState(0);
  const [sampling, sample] = useState<Sampling>("middle");
  const [titled, setTitled] = useState(true);
  const [page, go] = useState(0);
  const [revision, retry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [canCopy] = useState(canCopyPng);
  const copying = useRef<Preview>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error?: boolean; text: string }>();
  const savingTask = useRef<AbortController>();
  const range = ranges[scope];
  const pages = pageCount(range.length, columns);

  const { plan, fault } = useMemo(() => {
    if (!live) return { fault: new SheetFault("工程已有更改，请返回剪辑后重新打开。") };
    try {
      return { plan: planSheet(project, range, page, columns, sampling) };
    } catch (e) {
      return { fault: problem(e) };
    }
  }, [project, range, page, columns, sampling, live, revision]);
  const { preview, error, count } = usePreview(plan, titled);
  const issue = fault ?? error;
  useEffect(() => {
    setMessage(undefined);
    setPending(false);
    return () => {
      copying.current = undefined;
    };
  }, [plan, titled]);
  useEffect(() => () => savingTask.current?.abort(), []);
  function current() {
    const state = store.getState();
    return state.documentSerial === documentSerial && state.project === project;
  }
  async function copyPicture() {
    if (
      !canCopy ||
      !preview ||
      issue ||
      copying.current ||
      savingTask.current ||
      store.getState().busyLabel ||
      !current()
    )
      return;
    copying.current = preview;
    setPending(true);
    setMessage(undefined);
    try {
      // Reuse the exact decoded preview. No async conversion before the write:
      // WebKit requires a direct user gesture for image clipboard access.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": preview.image.blob })]);
      if (copying.current === preview && current()) {
        const label = pages > 1 ? "已复制第 " + (page + 1) + " 张分镜图" : "已复制分镜图";
        setMessage({ text: label + " · " + preview.image.width + " × " + preview.image.height });
      }
    } catch {
      if (copying.current === preview && current())
        setMessage({ error: true, text: "无法复制图片，可直接导出 PNG。" });
    } finally {
      if (copying.current === preview) {
        copying.current = undefined;
        setPending(false);
      }
    }
  }
  function copyShortcut(
    e: React.KeyboardEvent<HTMLDialogElement> | React.ClipboardEvent<HTMLDialogElement>,
  ) {
    if (
      "code" in e &&
      (e.nativeEvent.isComposing ||
        e.code !== "KeyC" ||
        !(e.metaKey || e.ctrlKey) ||
        e.shiftKey ||
        e.altKey)
    )
      return;
    if (
      !canCopy ||
      !preview ||
      e.defaultPrevented ||
      !(e.target instanceof Element) ||
      e.target.closest("dialog") !== e.currentTarget ||
      e.target.closest("input,textarea,[contenteditable=true]") ||
      window.getSelection()?.toString()
    )
      return;
    e.preventDefault();
    if (!("repeat" in e && e.repeat)) void copyPicture();
  }
  async function save() {
    if (!preview || savingTask.current || store.getState().busyLabel || !current()) return;
    const state = store.getState();
    const controller = new AbortController();
    copying.current = undefined;
    setPending(false);
    savingTask.current = controller;
    const label = "正在保存分镜图…";
    setSaving(true);
    setMessage(undefined);
    state.setBusy(label);
    const stop = store.subscribe(() => {
      if (!current()) controller.abort();
    });
    try {
      const name = sheetName(preview.plan, preview.titled);
      const path = await saveSheet(preview.image, name, controller.signal);
      if (!path || controller.signal.aborted || !current()) return;
      const done = (isTauriEnv() ? "已保存" : "已请求下载") + "第 " + (page + 1) + " 张分镜图";
      if (pages === 1) {
        close();
        state.showToast(
          "success",
          (isTauriEnv() ? "已保存分镜图" : "已开始下载分镜图") +
            " · " +
            preview.image.width +
            " × " +
            preview.image.height +
            (isTauriEnv() ? "\n" + path : ""),
        );
      } else setMessage({ text: done });
    } catch (e) {
      if (!controller.signal.aborted) setMessage({ error: true, text: errorMessage(e) });
    } finally {
      stop();
      if (store.getState().busyLabel === label) state.setBusy(null);
      savingTask.current = undefined;
      setSaving(false);
    }
  }
  function locate() {
    if (!issue?.cell || !current()) return;
    close();
    seekTo(issue.cell.start);
  }
  const description = plan
    ? plan.cells.length + " 镜 · " + plan.grid.rows + " 行 " + plan.grid.columns + " 列"
    : "";
  const remaining = plan ? plan.grid.rows * plan.grid.columns - plan.cells.length : 0;
  return (
    <Modal
      className="sheet-export"
      label="导出分镜图"
      close={saving ? undefined : close}
      onKeyDown={copyShortcut}
      onCopy={copyShortcut}
    >
      <header>
        <h2>导出分镜图</h2>
        <button disabled={saving} className="vd-icon" onClick={close} aria-label="关闭分镜图">
          <X size={17} aria-hidden />
        </button>
      </header>
      <div className="sheet-main">
        <div className="sheet-preview" aria-busy={!preview && !issue}>
          {issue ? (
            <div className="sheet-problem">
              <p role="alert">{issue.message}</p>
              {issue.cell && (
                <button className="vd-button" onClick={locate}>
                  定位镜头
                </button>
              )}
              {error && (
                <button className="vd-button" onClick={() => retry((n) => n + 1)}>
                  重试
                </button>
              )}
            </div>
          ) : preview ? (
            <SheetPreview
              key={preview.url}
              url={preview.url}
              plan={preview.plan}
              image={preview.image}
              description={description}
            />
          ) : (
            <div role="status">
              <LoaderCircle size={19} className="animate-spin" aria-hidden />
              {count && count === plan?.cells.length
                ? "正在排版…"
                : count
                  ? "已取帧 " + count + " / " + plan?.cells.length
                  : "正在从原片取帧…"}
            </div>
          )}
        </div>
        <fieldset disabled={saving}>
          <label>
            范围
            <select
              value={scope}
              onChange={(e) => {
                select(e.target.value as SheetScope);
                go(0);
              }}
            >
              <option value="episode">整集 · {ranges.episode.length} 镜</option>
              <option value="selection" disabled={!ranges.selection.length}>
                所选 · {ranges.selection.length} 镜
              </option>
              <option value="marks" disabled={!ranges.marks.length}>
                {ranges.marks.length ? "标记区间 · " + ranges.marks.length + " 镜" : "未设置标记"}
              </option>
            </select>
          </label>
          {pages > 1 && (
            <div className="sheet-pages" role="group" aria-label="分镜图翻页">
              <button
                className="vd-icon"
                aria-label="上一张分镜图"
                disabled={page === 0}
                onClick={() => go(page - 1)}
              >
                <ChevronLeft size={15} aria-hidden />
              </button>
              <span>
                第 {page + 1} / {pages} 张
              </span>
              <button
                className="vd-icon"
                aria-label="下一张分镜图"
                disabled={page + 1 >= pages}
                onClick={() => go(page + 1)}
              >
                <ChevronRight size={15} aria-hidden />
              </button>
            </div>
          )}
          <label>
            每镜取帧
            <select value={sampling} onChange={(e) => sample(e.target.value as Sampling)}>
              <option value="start">首帧</option>
              <option value="middle">中间帧</option>
              <option value="end">末帧</option>
            </select>
          </label>
          <label>
            列数
            <select
              value={columns}
              onChange={(e) => {
                const n = Number(e.target.value);
                go(Math.floor((page * gridCapacity(columns)) / gridCapacity(n)));
                setColumns(n);
              }}
            >
              <option value={0}>自动</option>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n} 列
                </option>
              ))}
            </select>
          </label>
          <div className="sheet-styles" role="group" aria-label="分镜图样式">
            <button aria-pressed={titled} onClick={() => setTitled(true)}>
              图文
            </button>
            <button aria-pressed={!titled} onClick={() => setTitled(false)}>
              纯画面
            </button>
          </div>
          <p className="sheet-legend">
            {titled
              ? "显示镜号、取帧时间和台词。过长的文字将省略。"
              : "画面无间隔排列，可用「拆分分镜图」逐格导入。"}
            {!titled && remaining > 0 && "末尾 " + remaining + " 格为黑场。"}
          </p>
        </fieldset>
      </div>
      <footer>
        <span role={message?.error ? "alert" : "status"}>
          {message?.text ??
            (preview
              ? "PNG　" + preview.image.width + " × " + preview.image.height + "　·　" + description
              : description)}
        </span>
        <button className="vd-button" disabled={saving} onClick={close}>
          返回剪辑
        </button>
        {canCopy && (
          <button
            className="vd-button"
            disabled={!preview || !!issue || saving}
            aria-disabled={pending || undefined}
            aria-busy={pending || undefined}
            title={"复制整张分镜图 (" + shortcutText("⌘C") + ")"}
            aria-label="复制整张分镜图"
            onClick={() => void copyPicture()}
          >
            {pending ? "复制中…" : "复制整张"}
          </button>
        )}
        <button
          className="vd-button is-primary"
          disabled={!preview || !!issue || saving}
          onClick={() => void save()}
        >
          {saving ? "正在保存…" : pages > 1 ? "导出本张" : "导出 PNG"}
        </button>
      </footer>
    </Modal>
  );
}
