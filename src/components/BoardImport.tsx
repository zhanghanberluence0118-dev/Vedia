import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  FolderOpen,
  Grid2X2,
  LoaderCircle,
  Replace,
  ScanLine,
  X,
} from "lucide-react";
import { boardCells, readBoard, type BoardCell, type BoardGrid } from "../lib/boardFrames";
import { detectBoard } from "../lib/boardDetection";
import { boardDirectory, importBoard } from "../lib/boardImport";
import { boardPlan, type BoardDestination } from "../lib/boardPlacement";
import { browserMediaAccept } from "../lib/browserMedia";
import { safeStem } from "../lib/browserFiles";
import { editingText, pastedPictures } from "../lib/picturePaste";
import { shortcutText } from "../lib/keys";
import { chooseLocalFiles } from "../lib/localFile";
import { errorMessage, isTauriEnv } from "../lib/api";
import { useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { Modal } from "./Modal";
import { BoardPreview, orderedCells, type BoardOrder } from "./BoardPreview";
import "../styles/board.css";

interface Source {
  image: ImageBitmap;
  name: string;
  suggested?: GridValues;
}
interface Task {
  controller: AbortController;
  writing: boolean;
}

const initialGrid = { rows: "2", columns: "2", gap: "0", margin: "0" };
type GridValues = typeof initialGrid;
function sameGrid(a: GridValues, b: GridValues) {
  return a.rows === b.rows && a.columns === b.columns && a.gap === b.gap && a.margin === b.margin;
}
const fields = [
  ["rows", "行数"],
  ["columns", "列数"],
  ["gap", "间距"],
  ["margin", "外边距"],
] as const;
const number = (value: string) => (value.trim() === "" ? NaN : Number(value));
const sceneName = (file: string) =>
  file &&
  Array.from(safeStem(file.replace(/\.[^.]+$/, "")))
    .slice(0, 48)
    .join("");
const reading = "正在读取分镜图…";
const importing = "正在提取分镜…";

interface Props {
  close: () => void;
  back?: () => void;
  incoming?: File;
}
export default function BoardImport({ close, back, incoming }: Props) {
  const [target] = useState(() => {
    const { project, selectedShotId } = store.getState();
    return { project, selectedShotId };
  });
  const [source, setSource] = useState<Source | null>(null);
  const [values, setValues] = useState(initialGrid);
  const customized = useRef(false);
  const [prior, setPrior] = useState<{ values: GridValues; skipped: Set<number> }>();
  const suggested = source?.suggested;
  const usingSuggestion = !!suggested && sameGrid(suggested, values);
  const [title, setTitle] = useState("");
  const [placement, setPlacement] = useState<BoardDestination>("scene");
  const [style, setStyle] = useState<"whole" | "grid">();
  const whole = !!incoming && (style ? style === "whole" : !suggested);
  const [wholePlacement, setWholePlacement] = useState<BoardDestination>(
    target.selectedShotId ? "versions" : "scene",
  );
  const destination = whole ? wholePlacement : placement;
  const setDestination = whole ? setWholePlacement : setPlacement;
  const label = incoming ? "粘贴画面" : "拆分分镜图";
  const [match, setMatch] = useState(true);
  const [time, setTime] = useState("3");
  const [order, setOrder] = useState<BoardOrder>("rows");
  const [skipped, setSkipped] = useState(new Set<number>());
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [over, setOver] = useState(false);
  const [path, setPath] = useState("");
  const task = useRef<Task | null>(null);
  const bitmap = useRef<ImageBitmap | null>(null);
  const chooseButton = useRef<HTMLButtonElement>(null);
  const modeButtons = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const desktop = isTauriEnv();
  const busy = !!status;
  useEffect(() => {
    if (!busy && !source && document.activeElement === document.body)
      chooseButton.current?.focus({ preventScroll: true });
  }, [busy, source]);
  useEffect(() => {
    if (!incoming || !source || busy) return;
    if (document.activeElement !== document.body && document.activeElement !== closeButton.current)
      return;
    const el = modeButtons.current;
    const target = whole
      ? el?.querySelector<HTMLButtonElement>("[aria-pressed=true]")
      : el
          ?.closest(".board-body")
          ?.querySelector<HTMLButtonElement>('.board-contact button[tabindex="0"]');
    target?.focus({ preventScroll: true });
  }, [incoming, source, whole, busy]);

  useEffect(
    () => () => {
      task.current?.controller.abort();
      task.current = null;
      bitmap.current?.close();
      bitmap.current = null;
    },
    [],
  );

  useEffect(() => {
    if (incoming) void read([incoming], true);
  }, [incoming]);

  const grid: BoardGrid = whole
    ? { rows: 1, columns: 1 }
    : {
        rows: number(values.rows),
        columns: number(values.columns),
        gap: number(values.gap),
        margin: number(values.margin),
      };
  let cells: BoardCell[] = [];
  let warning = "";
  if (source) {
    try {
      cells = boardCells(source.image.width, source.image.height, grid);
    } catch (e) {
      warning = errorMessage(e);
    }
  }
  const selected = whole
    ? [0]
    : orderedCells(cells.length, grid.columns, order).filter((i) => !skipped.has(i));
  const settings = {
    destination,
    matchShotLength: match,
    title: whole && destination !== "scene" ? sceneName(source?.name ?? "") || "粘贴画面" : title,
    seconds: number(time),
  };
  let plan: ReturnType<typeof boardPlan> | undefined;
  if (source && !warning) {
    try {
      plan = boardPlan(target.project, target.selectedShotId, selected.length, settings);
    } catch (e) {
      warning = errorMessage(e);
    }
  }
  const scene = destination === "scene";
  const writing = task.current?.writing;
  function changeGrid(field: keyof typeof values, value: string) {
    customized.current = true;
    setStyle("grid");
    setPrior(undefined);
    setValues({ ...values, [field]: value });
    if (field === "rows" || field === "columns") setSkipped(new Set());
    setError("");
  }
  function toggleGrid() {
    if (!suggested) return;
    if (usingSuggestion && prior) {
      setValues(prior.values);
      setSkipped(prior.skipped);
      customized.current = true;
      setPrior(undefined);
    } else if (!usingSuggestion) {
      setPrior({ values, skipped });
      setValues(suggested);
      if (values.rows !== suggested.rows || values.columns !== suggested.columns) setSkipped(new Set());
      customized.current = false;
    }
    setError("");
  }
  function cancel() {
    if (task.current?.writing) return;
    if (task.current) task.current.controller.abort();
    else close();
  }

  function paste(e: React.ClipboardEvent<HTMLDialogElement>) {
    if (
      e.defaultPrevented ||
      task.current ||
      !(e.target instanceof Element) ||
      e.target.closest("dialog") !== e.currentTarget ||
      editingText(e.target)
    )
      return;
    const files = pastedPictures(e.clipboardData);
    if (!files) return;
    e.preventDefault();
    e.stopPropagation();
    void read(files, true);
  }

  async function read(dropped?: File[], pasted = false) {
    if (task.current) return;
    const work = (task.current = { controller: new AbortController(), writing: false });
    const { signal } = work.controller;
    setError("");
    setStatus(reading);
    try {
      const files = dropped ?? (await chooseLocalFiles(browserMediaAccept("image"), false, signal));
      if (!files.length || signal.aborted) return;
      if (files.length !== 1) throw Error("请一次选择一张分镜图。");
      const file = files[0];
      const image = await readBoard(file, signal);
      if (signal.aborted) {
        image.close();
        return;
      }
      const guess = detectBoard(image);
      const suggested = guess && {
        rows: String(guess.rows),
        columns: String(guess.columns),
        margin: String(guess.margin),
        gap: String(guess.gap),
      };
      bitmap.current?.close();
      bitmap.current = image;
      const name = pasted && (!file.name || file.name === "image.png") ? "" : file.name;
      setSource({ image, name, suggested });
      // Replacing the image is often used to bring in a second pass. Preserve
      // any manually adjusted grid and offer the new measurements alongside.
      if (!customized.current) setValues(suggested ?? initialGrid);
      setPrior(
        !customized.current && suggested && !sameGrid(suggested, initialGrid)
          ? { values: initialGrid, skipped: new Set() }
          : undefined,
      );
      if (!source || title === sceneName(source.name)) setTitle(sceneName(name));
      setSkipped(new Set());
    } catch (e) {
      if (!signal.aborted) setError(errorMessage(e));
    } finally {
      if (work === task.current) {
        task.current = null;
        setStatus("");
      }
    }
  }

  async function commit() {
    if (!source || !plan || task.current || store.getState().busyLabel) return;
    const work: Task = { controller: new AbortController(), writing: false };
    task.current = work;
    setError("");
    setStatus(importing);
    store.getState().setBusy(importing);
    const { signal } = work.controller;
    try {
      await importBoard({
        ...target,
        grid,
        settings,
        selected,
        image: source.image,
        signal,
        progress: (done, total) => {
          if (!signal.aborted) setStatus("已提取 " + done + " / " + total + " 格");
        },
        writing: () => {
          work.writing = true;
          setStatus("正在保存分镜素材…");
        },
      });
      const text = scene
        ? "已加入 " + selected.length + " 个镜头"
        : "已加入 " + selected.length + " 个画面版本";
      store.setState({ toast: { text, type: "success", undoProject: store.getState().project } });
      close();
    } catch (e) {
      if (!signal.aborted) setError(errorMessage(e));
    } finally {
      if (store.getState().busyLabel === importing) store.getState().setBusy(null);
      if (task.current === work) {
        task.current = null;
        setStatus("");
      }
    }
  }

  async function reveal() {
    try {
      setPath(await boardDirectory(true));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const footerText =
    source && cells.length
      ? cells[0].width + " × " + cells[0].height + (whole ? " 像素" : " 像素 / 格")
      : "";
  return (
    <Modal
      label={label}
      className={"board-import" + (source ? " has-board" : "")}
      close={cancel}
      onPaste={paste}
      onKeyDown={(e) => {
        if (
          e.nativeEvent.isComposing ||
          e.defaultPrevented ||
          e.key !== "Enter" ||
          !(e.metaKey || e.ctrlKey) ||
          e.altKey ||
          e.shiftKey
        )
          return;
        e.preventDefault();
        if (!e.repeat) void commit();
      }}
    >
      <header>
        {back && (
          <button
            className="vd-icon"
            title="返回工程管理"
            aria-label="返回工程管理"
            disabled={busy}
            onClick={back}
          >
            <ArrowLeft size={17} aria-hidden />
          </button>
        )}
        <h2>{label}</h2>
        <span />
        {source && (
          <>
            {source.name && (
              <span className="board-file" title={source.name}>
                {source.name}
              </span>
            )}
            <button
              className="vd-button is-quiet"
              disabled={busy}
              title={"更换图片，也可按 " + shortcutText("⌘V") + " 粘贴"}
              onClick={() => void read()}
            >
              <Replace size={14} aria-hidden />
              更换
            </button>
          </>
        )}
        <button
          ref={closeButton}
          className="vd-icon"
          title="关闭"
          aria-label="关闭"
          disabled={busy}
          onClick={close}
        >
          <X size={17} aria-hidden />
        </button>
      </header>
      {!source ? (
        <div className="board-start">
          <button
            className={over ? "is-over" : ""}
            ref={chooseButton}
            aria-label="选择分镜图"
            disabled={busy}
            onClick={() => void read()}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              void read(Array.from(e.dataTransfer.files));
            }}
          >
            {busy ? (
              <LoaderCircle className="animate-spin" size={28} aria-hidden />
            ) : (
              <Grid2X2 size={29} strokeWidth={1.4} aria-hidden />
            )}
            <strong>{busy ? status : "选择分镜图"}</strong>
            <span>
              {!desktop && "可拖入图片，"}按 {shortcutText("⌘V")} 粘贴
            </span>
          </button>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <p>支持 PNG、JPEG、WebP 和 BMP，可逐镜排列或加入版本池。</p>
          )}
        </div>
      ) : (
        <>
          <div className="board-body">
            <BoardPreview
              whole={whole}
              image={source.image}
              cells={cells}
              columns={grid.columns}
              order={order}
              setOrder={setOrder}
              selected={selected}
              change={setSkipped}
              disabled={busy}
            />
            <fieldset className="board-options" disabled={busy}>
              {incoming && (
                <div ref={modeButtons} className="board-mode" role="group" aria-label="粘贴方式">
                  <button
                    aria-pressed={whole}
                    onClick={() => {
                      setStyle("whole");
                      setError("");
                    }}
                  >
                    整张图片
                  </button>
                  <button
                    aria-pressed={!whole}
                    onClick={() => {
                      setStyle("grid");
                      setError("");
                    }}
                  >
                    拆成多格
                  </button>
                </div>
              )}
              {!whole && (
                <>
                  {suggested && (
                    <div className="board-detection">
                      <span role="status">
                        <ScanLine size={14} aria-hidden />
                        识别到 {suggested.rows} 行 {suggested.columns} 列
                      </span>
                      {(!usingSuggestion || prior) && (
                        <button
                          type="button"
                          aria-label={usingSuggestion ? "还原分格设置" : "应用识别的网格"}
                          title={
                            usingSuggestion
                              ? "还原分格设置"
                              : "间距 " + suggested.gap + " px · 外边距 " + suggested.margin + " px"
                          }
                          onClick={toggleGrid}
                        >
                          {usingSuggestion ? "还原" : "应用"}
                        </button>
                      )}
                    </div>
                  )}
                  <div className="board-fields">
                    {fields.map(([id, label]) => {
                      const pixel = id === "gap" || id === "margin";
                      return (
                        <label key={id}>
                          <span>{label}</span>
                          <span className="board-input">
                            <input
                              type="number"
                              aria-label={label}
                              min={pixel ? 0 : 1}
                              max={pixel ? 16384 : 32}
                              value={values[id]}
                              onChange={(e) => changeGrid(id, e.target.value)}
                            />
                            {pixel && <small>px</small>}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </>
              )}
              <div className="board-destination">
                <label>
                  <span>加入方式</span>
                  <span className="board-input">
                    <select
                      aria-label="加入方式"
                      value={destination}
                      onChange={(e) => {
                        setError("");
                        setDestination(e.target.value as BoardDestination);
                      }}
                    >
                      <option value="scene">新建场次</option>
                      {!whole && (
                        <option disabled={!target.selectedShotId} value="following">
                          从当前镜头逐镜加入
                        </option>
                      )}
                      <option disabled={!target.selectedShotId} value="versions">
                        {whole ? "加入当前镜头" : "全部加入当前版本池"}
                      </option>
                    </select>
                    <ChevronDown size={14} aria-hidden />
                  </span>
                </label>
                {scene ? (
                  <label>
                    <span>场次名称</span>
                    <input
                      className="board-input"
                      aria-label="场次名称"
                      type="text"
                      maxLength={64}
                      placeholder={plan?.name}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>
                ) : (
                  <label className="board-match">
                    <input
                      type="checkbox"
                      checked={match}
                      onChange={(e) => setMatch(e.target.checked)}
                    />
                    {whole ? "沿用当前镜头时长" : "沿用每个镜头的时长"}
                  </label>
                )}
                {(scene || !match) && (
                  <label className="board-duration">
                    <span>每格时长</span>
                    <span className="board-input">
                      <input
                        type="number"
                        aria-label={whole ? "画面时长" : "每格时长"}
                        min={0.1}
                        max={60}
                        step=".1"
                        value={time}
                        onChange={(e) => setTime(e.target.value)}
                      />
                      <small>秒</small>
                    </span>
                  </label>
                )}
                {scene ? (
                  <p>
                    {plan?.timing
                      ? (whole ? "画面 " : "每格 ") +
                        plan.timing.frames +
                        " 帧，共 " +
                        Number(((plan.timing.duration * selected.length) / 1e6).toFixed(3)) +
                        " 秒"
                      : "按工程帧率取整。"}
                  </p>
                ) : (
                  <p>
                    {whole && plan?.targets[0]
                      ? plan.targets[0].active_picture_id
                        ? "作为「" + plan.targets[0].title + "」的新候选，保留当前画面。"
                        : "用作「" + plan.targets[0].title + "」的画面。"
                      : "有入选画面的镜头会保留当前版本。"}
                  </p>
                )}
              </div>
              {desktop && (
                <button
                  className="board-folder"
                  title={path || "在访达中显示"}
                  onClick={() => void reveal()}
                >
                  <FolderOpen size={14} aria-hidden />
                  分镜素材文件夹
                </button>
              )}
            </fieldset>
          </div>
          <footer>
            <div>
              {busy ? (
                <p role="status">
                  <LoaderCircle className="animate-spin" size={14} aria-hidden />
                  {status}
                </p>
              ) : error || warning ? (
                <p role="alert">{error || warning}</p>
              ) : (
                <p>{footerText}</p>
              )}
            </div>
            <button className="vd-button" disabled={writing} onClick={cancel}>
              {busy ? "停止" : "取消"}
            </button>
            <button
              className="vd-button is-primary"
              disabled={busy || !plan}
              title={"确认加入 (" + shortcutText("⌘Enter") + ")"}
              onClick={() => void commit()}
            >
              {whole
                ? scene
                  ? "加入镜头"
                  : "加入画面"
                : selected.length
                  ? "加入 " + selected.length + " 格"
                  : "加入分镜"}
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}
