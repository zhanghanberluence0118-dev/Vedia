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
  Array.from(safeStem(file.replace(/\.[^.]+$/, "")))
    .slice(0, 48)
    .join("");
const reading = "正在读取分镜图…";
const importing = "正在提取分镜…";

export default function BoardImport({ close, back }: { close: () => void; back: () => void }) {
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
  const [destination, setDestination] = useState<BoardDestination>("scene");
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
  const desktop = isTauriEnv();
  const busy = !!status;
  useEffect(() => {
    if (!busy && !source && document.activeElement === document.body)
      chooseButton.current?.focus({ preventScroll: true });
  }, [busy, source]);

  useEffect(
    () => () => {
      task.current?.controller.abort();
      task.current = null;
      bitmap.current?.close();
      bitmap.current = null;
    },
    [],
  );

  const grid: BoardGrid = {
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
  const selected = orderedCells(cells.length, grid.columns, order).filter((i) => !skipped.has(i));
  const settings = { destination, matchShotLength: match, title, seconds: number(time) };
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
      e.target.closest("input,textarea,[contenteditable=true]")
    )
      return;
    // Only handle image files actually delivered with the user's paste.
    // Ignore text, HTML and remote image addresses, and never poll the clipboard.
    if (!e.clipboardData) return;
    const files = Array.from(e.clipboardData.files);
    if (!files.length) {
      for (const item of Array.from(e.clipboardData.items ?? [])) {
        if (item.kind !== "file") continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (!files.some((file) => file.type.startsWith("image/"))) return;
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
      const name = pasted && (!file.name || file.name === "image.png") ? "粘贴的分镜图" : file.name;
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
    source && cells.length ? cells[0].width + " × " + cells[0].height + " 像素 / 格" : "";
  return (
    <Modal
      label="拆分分镜图"
      className={"board-import" + (source ? " has-board" : "")}
      close={cancel}
      onPaste={paste}
    >
      <header>
        <button
          className="vd-icon"
          title="返回工程管理"
          aria-label="返回工程管理"
          disabled={busy}
          onClick={back}
        >
          <ArrowLeft size={17} />
        </button>
        <h2>拆分分镜图</h2>
        <span />
        {source && (
          <>
            <span className="board-file" title={source.name}>
              {source.name}
            </span>
            <button
              className="vd-button is-quiet"
              disabled={busy}
              title={"更换图片，也可按 " + shortcutText("⌘V") + " 粘贴"}
              onClick={() => void read()}
            >
              <Replace size={14} />
              更换
            </button>
          </>
        )}
        <button className="vd-icon" title="关闭" aria-label="关闭" disabled={busy} onClick={close}>
          <X size={17} />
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
              <LoaderCircle className="animate-spin" size={28} />
            ) : (
              <Grid2X2 size={29} strokeWidth={1.4} />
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
                      <option disabled={!target.selectedShotId} value="following">
                        从当前镜头逐镜加入
                      </option>
                      <option disabled={!target.selectedShotId} value="versions">
                        全部加入当前版本池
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
                    沿用每个镜头的时长
                  </label>
                )}
                {(scene || !match) && (
                  <label className="board-duration">
                    <span>每格时长</span>
                    <span className="board-input">
                      <input
                        type="number"
                        aria-label="每格时长"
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
                      ? "每格 " +
                        plan.timing.frames +
                        " 帧，共 " +
                        Number(((plan.timing.duration * selected.length) / 1e6).toFixed(3)) +
                        " 秒"
                      : "按工程帧率取整。"}
                  </p>
                ) : (
                  <p>有入选画面的镜头会保留当前版本。</p>
                )}
              </div>
              {desktop && (
                <button
                  className="board-folder"
                  title={path || "在访达中显示"}
                  onClick={() => void reveal()}
                >
                  <FolderOpen size={14} />
                  分镜素材文件夹
                </button>
              )}
            </fieldset>
          </div>
          <footer>
            <div>
              {busy ? (
                <p role="status">
                  <LoaderCircle className="animate-spin" size={14} />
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
              onClick={() => void commit()}
            >
              {selected.length ? "加入 " + selected.length + " 格" : "加入分镜"}
            </button>
          </footer>
        </>
      )}
    </Modal>
  );
}
