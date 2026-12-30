import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowRight,
  AudioLines,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Film,
  Folder,
  FolderOpen,
  Image,
  Search,
  X,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { isTauriEnv, probePaths } from "../lib/api";
import { basename } from "../lib/mediaManager";
import {
  destinations,
  importList,
  included,
  inspectFolders,
  prepareImports,
  previewImports,
  relativeFile,
  slotOf,
  suggestFolders,
  verifyImports,
  type Destination,
  type FolderScan,
  type ShotAsset,
  type ShotFolder,
} from "../lib/folderImport";
import { useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Project } from "../types/vedia";
import { MediaCover, MediaMonitor, dimensions } from "./MediaMonitor";
import { action, field, MediaPanel, primary, useMediaTask, type MediaPanelProps } from "./MediaPanel";
import "../styles/folders.css";

const PAGE = 24;
const title = "按镜头目录导入";
const normalized = (value: string) => value.normalize("NFKC").toLocaleLowerCase().trim();
const terms = (value: string) => normalized(value).split(/\s+/).filter(Boolean);
const matches = (text: string, words: string[], target?: Destination) => {
  if (!words.length) return true;
  const value = normalized(
    text + " " + (target ? [target.label, target.code, target.description].join(" ") : ""),
  );
  return words.every((w) =>
    /^#\d+$/.test(w) ? target?.index === Number(w.slice(1)) : value.includes(w),
  );
};
const slotName = (slot: ShotAsset["slot"]) => (slot === "picture" ? "画面" : "配音");
const targetName = (target: Destination) => target.code + " · " + target.title;
const folderSummary = (folder: string, target: Destination) => {
  if (normalized(folder) === normalized(target.code))
    return [target.title, target.sceneTitle].filter(Boolean).join(" · ");
  if (normalized(folder) === normalized(target.title))
    return [target.code, target.sceneTitle].filter(Boolean).join(" · ");
  return targetName(target);
};
const basenameRoot = (path: string) => basename(path.replace(/[\\/]+$/, "")) || path;
type Plan = ReturnType<typeof inspectFolders>;
type Preview = { batch: ShotAsset[]; skipped: number };

function CheckBox({
  label,
  checked,
  mixed,
  disabled,
  change,
}: {
  label: string;
  checked: boolean;
  mixed?: boolean;
  disabled?: boolean;
  change: () => void;
}) {
  return (
    <input
      type="checkbox"
      className="folder-check"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      ref={(el) => {
        if (el) el.indeterminate = !!mixed;
      }}
      onChange={change}
    />
  );
}

function SearchBox({
  name,
  value,
  change,
  enter,
}: {
  name: string;
  value: string;
  change: (text: string) => void;
  enter?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="media-search">
      <Search size={14} aria-hidden />
      <input
        ref={input}
        type="search"
        aria-label={name}
        value={value}
        placeholder={name}
        autoComplete="off"
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && value) {
            e.preventDefault();
            change("");
          } else if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            enter?.();
          }
        }}
      />
      {value && (
        <button
          className="vd-icon"
          aria-label="清空搜索"
          onClick={() => {
            change("");
            input.current?.focus();
          }}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

function Pager({ page, count, go }: { page: number; count: number; go: (index: number) => void }) {
  if (count <= PAGE) return null;
  return (
    <div className="media-pagination">
      <button
        className="vd-icon"
        aria-label="上一页"
        disabled={!page}
        onClick={() => go((page - 1) * PAGE)}
      >
        <ChevronLeft size={14} />
      </button>
      {page + 1} / {Math.ceil(count / PAGE)}
      <button
        className="vd-icon"
        aria-label="下一页"
        disabled={(page + 1) * PAGE >= count}
        onClick={() => go((page + 1) * PAGE)}
      >
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

// The list renders at most one page. Keep keyboard navigation on the
// underlying sequence so the next item remains reachable across pages.
function usePage<T>(
  items: T[],
  key: (item: T) => string,
  selected: string,
  select: (id: string) => void,
) {
  const list = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const index = Math.max(
    0,
    items.findIndex((item) => key(item) === selected),
  );
  const page = Math.floor(index / PAGE);
  const visible = items.slice(page * PAGE, (page + 1) * PAGE);
  const current = items[index];
  function go(to: number) {
    const item = items[Math.min(items.length - 1, Math.max(0, to))];
    if (!item) return;
    if (item === current) list.current?.querySelector<HTMLElement>("[data-focus]")?.focus();
    else {
      pending.current = true;
      select(key(item));
    }
  }
  const active = current ? key(current) : "";
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>("[data-focus]");
    if (pending.current) row?.focus();
    else row?.scrollIntoView({ block: "nearest" });
    pending.current = false;
  }, [active]);
  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.metaKey || e.ctrlKey || e.defaultPrevented || e.nativeEvent.isComposing) return;
    const position =
      Number((e.target as HTMLElement).closest("[aria-posinset]")?.getAttribute("aria-posinset")) ||
      index + 1;
    const at = position - 1;
    const aim: Record<string, number> = {
      ArrowUp: at - 1,
      ArrowDown: at + 1,
      PageDown: at + PAGE,
      PageUp: at - PAGE,
      Home: 0,
      End: items.length - 1,
    };
    if (typeof aim[e.key] === "number") {
      e.preventDefault();
      go(aim[e.key]);
    }
  }
  return { list, visible, current, go, navigate, page };
}

function Start({
  root,
  loose,
  scan,
  anyShots,
}: {
  root: string;
  loose: number;
  scan: () => void;
  anyShots: boolean;
}) {
  const disabled = !isTauriEnv() || !anyShots;
  return (
    <div className="folder-start">
      <div className="folder-intro">
        <FolderOpen size={34} strokeWidth={1.4} />
        <h3>{!anyShots ? "本集还没有镜头" : root ? "没有可导入的子目录" : "选择镜头的父目录"}</h3>
        <p>
          {!anyShots
            ? "先回到分镜添加镜头，再为它们分配素材。"
            : !isTauriEnv()
              ? "目录导入可在桌面版使用。"
              : root
                ? "请选择包含视频、图片或音频子目录的文件夹。" +
                  (loose ? "已跳过 " + loose + " 个散放文件。" : "")
                : "一级子目录各对应一个镜头。视频和图片加入画面，音频加入配音。子目录内的多轮生成会一起读取。"}
        </p>
        <button onClick={scan} disabled={disabled} className={primary}>
          {root ? "更换目录" : "选择父目录"}
        </button>
      </div>
      <div className="folder-example">
        <h4>目录示例</h4>
        <div>
          <Folder size={16} />
          第一集
        </div>
        <div>
          <Folder size={16} />
          S01-01<span>第 1 场第 1 镜</span>
        </div>
        <div>
          <Film size={15} />
          全景.mp4
        </div>
        <div>
          <AudioLines size={15} />
          旁白.wav
        </div>
        <div>
          <Folder size={16} />
          雨中候车<span>匹配镜头标题</span>
        </div>
        <div>
          <Film size={15} />
          第二轮 / 近景.mov
        </div>
      </div>
    </div>
  );
}

function TargetPicker({
  row,
  options,
  rows,
  choose,
  close,
}: {
  row: ShotFolder;
  options: Destination[];
  rows: ShotFolder[];
  choose: (shotId: string) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(row.shotId);
  const reserved = useMemo(
    () => new Set(rows.filter((r) => r !== row && r.enabled).map((r) => r.shotId)),
    [rows, row],
  );
  const candidates = useMemo(() => new Set(row.candidates), [row]);
  const results = useMemo(() => {
    const words = terms(query);
    const filtered = options.filter((item) => matches("", words, item));
    return [
      ...filtered.filter((item) => candidates.has(item.id)),
      ...filtered.filter((item) => !candidates.has(item.id)),
    ];
  }, [query, options, candidates]);
  const { list, visible, current, page, go, navigate } = usePage(
    results,
    (item) => item.id,
    selected,
    setSelected,
  );
  const header = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    header.current?.querySelector("input")?.focus();
  }, []);
  return (
    <div
      className="folder-picker"
      onKeyDown={(e) => {
        if (!e.defaultPrevented && e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          close();
        }
      }}
    >
      <div className="folder-picker-head" ref={header}>
        <SearchBox
          name="搜索镜头、台词或 #镜号"
          value={query}
          change={(text) => {
            setQuery(text);
            setSelected("");
          }}
          enter={() => go(0)}
        />
        <button className="vd-button is-quiet" onClick={close}>
          取消
        </button>
      </div>
      <div
        className="media-list"
        aria-label="目标镜头列表"
        ref={list}
        role="listbox"
        onKeyDown={navigate}
      >
        {!visible.length && <p className="folder-empty">没有匹配的镜头</p>}
        {visible.map((item, i) => (
          <button
            key={item.id}
            role="option"
            data-focus={current === item || undefined}
            aria-selected={current === item}
            aria-setsize={results.length}
            aria-posinset={page * PAGE + i + 1}
            tabIndex={current === item ? 0 : -1}
            onClick={() => choose(item.id)}
          >
            <span className="folder-number">#{item.index}</span>
            <span className="media-name">
              <strong title={item.label}>{targetName(item)}</strong>
              <span>{[item.sceneTitle, item.description].filter(Boolean).join(" · ")}</span>
            </span>
            {row.shotId === item.id ? (
              <Check size={15} aria-label="当前目标" />
            ) : reserved.has(item.id) ? (
              <span className="media-warning">已占用</span>
            ) : candidates.has(item.id) ? (
              <span>匹配</span>
            ) : null}
          </button>
        ))}
      </div>
      <Pager page={page} count={results.length} go={go} />
    </div>
  );
}

function MappingDetail({
  root,
  row,
  rows,
  options,
  plan,
  change,
  keep,
}: {
  root: string;
  row: ShotFolder;
  rows: ShotFolder[];
  options: Destination[];
  plan: Plan;
  change: (patch: Partial<ShotFolder>) => void;
  keep: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const description = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const target = options.find((item) => item.id === row.shotId);
  const skip = new Set(row.excluded);
  const prior = plan.used.get(row.shotId);
  const others =
    row.enabled && plan.repeated.has(row.shotId)
      ? rows.filter((r) => r !== row && r.enabled && r.shotId === row.shotId)
      : [];
  const words = terms(query);
  const paths = words.length
    ? row.paths.filter((p) => matches(relativeFile(p, root, row.name), words))
    : row.paths;
  const available = paths.filter((p) => !prior?.has(p));
  const checked = available.filter((p) => !skip.has(p)).length;
  const all = checked > 0 && checked === available.length;
  const pageFiles = paths.slice(page * PAGE, (page + 1) * PAGE);
  const files = useRef<HTMLDivElement>(null);
  const jump = useRef(false);
  function focusFile() {
    const first = files.current?.querySelector<HTMLInputElement>(".folder-files input:enabled");
    (first ?? trigger.current)?.focus();
  }
  useLayoutEffect(() => {
    if (files.current) files.current.scrollTop = 0;
    if (jump.current) focusFile();
    jump.current = false;
  }, [page, query]);
  useLayoutEffect(() => {
    if (!picking && restore.current) trigger.current?.focus({ preventScroll: true });
    restore.current = false;
  }, [picking]);
  function close() {
    restore.current = true;
    setPicking(false);
  }
  if (picking)
    return (
      <TargetPicker
        row={row}
        options={options}
        rows={rows}
        close={close}
        choose={(shotId) => {
          change({ shotId, reason: "手动指定" });
          close();
        }}
      />
    );
  return (
    <div ref={files} className="media-detail folder-detail" aria-label="目录设置" role="region">
      <div className="folder-detail-head">
        <h3 title={row.name}>{row.name}</h3>
        {plan.duplicates.has(row.name) ? (
          <span>已全部导入</span>
        ) : !row.enabled && target ? (
          <button className="vd-button is-quiet" onClick={() => change({ enabled: true })}>
            加入本次导入
          </button>
        ) : (
          <span>
            {target ? row.reason : row.candidates?.length ? "请选择匹配的镜头" : "请选择目标镜头"}
          </span>
        )}
      </div>
      <button
        ref={trigger}
        className="folder-target"
        aria-label={"目标镜头 " + row.name}
        aria-describedby={description}
        aria-haspopup="listbox"
        onClick={() => setPicking(true)}
      >
        <span className="media-name" id={description}>
          <strong>{target ? targetName(target) : "选择目标镜头"}</strong>
          {target && <span>{[target.sceneTitle, target.description].filter(Boolean).join(" · ")}</span>}
        </span>
        <ChevronDown size={16} />
      </button>
      {others.length > 0 && (
        <div className="folder-conflict">
          <span>
            与「{others[0].name}」{others.length > 1 ? "等 " + others.length + " 个目录" : ""}
            指向同一镜头
          </span>
          <button className={action} onClick={keep}>
            仅保留此目录
          </button>
        </div>
      )}
      <div className="folder-pick-head">
        <label>
          <CheckBox
            label="选中显示的文件"
            checked={all}
            mixed={!all && !!checked}
            disabled={!available.length}
            change={() => {
              for (const p of available) all ? skip.add(p) : skip.delete(p);
              change({ excluded: [...skip] });
            }}
          />
          文件{" "}
          <span>
            {checked} / {paths.length}
          </span>
        </label>
        {row.paths.length > 8 && (
          <SearchBox
            name="查找文件"
            value={query}
            enter={focusFile}
            change={(q) => {
              setQuery(q);
              setPage(0);
            }}
          />
        )}
      </div>
      <div className="folder-files">
        {!paths.length && <p className="folder-empty">没有匹配的文件</p>}
        {pageFiles.map((path) => {
          const voice = slotOf(path) === "voice";
          const Icon = voice ? AudioLines : /\.(png|jpe?g|webp|bmp)$/i.test(path) ? Image : Film;
          const label = relativeFile(path, root, row.name);
          const duplicate = prior?.has(path);
          return (
            <label key={path} data-existing={duplicate || undefined} title={path}>
              <CheckBox
                label={"导入文件 " + label}
                checked={!skip.has(path) && !duplicate}
                disabled={duplicate}
                change={() => {
                  if (skip.has(path)) skip.delete(path);
                  else skip.add(path);
                  change({ excluded: [...skip] });
                }}
              />
              <Icon size={15} />
              <span>{label}</span>
              <small>{duplicate ? "已导入" : voice ? "配音" : "画面"}</small>
            </label>
          );
        })}
      </div>
      <Pager
        page={page}
        count={paths.length}
        go={(i) => {
          jump.current = true;
          setPage(Math.floor(i / PAGE));
        }}
      />
    </div>
  );
}

type TargetMap = Map<string, Destination>;
function Tools({
  name,
  value,
  change,
  enter,
  children,
}: {
  name: string;
  value: string;
  change: (value: string) => void;
  enter: () => void;
  children: ReactNode;
}) {
  return (
    <div className="media-tools">
      <SearchBox name={name} value={value} change={change} enter={enter} />
      {children}
    </div>
  );
}

type Browse = { query: string; filter: string; selected: string };
const initialBrowse: Browse = { query: "", filter: "all", selected: "" };
function Mapping({
  project,
  root,
  loose,
  rows,
  targets,
  setRows,
  scan,
  preflight,
  view,
  update,
}: {
  view: Browse;
  update: (view: Browse) => void;
  project: Project;
  root: string;
  loose: number;
  rows: ShotFolder[];
  targets: TargetMap;
  setRows: (rows: ShotFolder[]) => void;
  scan: () => void;
  preflight: () => void;
}) {
  const { query, filter, selected } = view;
  const setSelected = (selected: string) => update({ ...view, selected });
  const plan = useMemo(() => inspectFolders(project, rows), [project, rows]);
  const options = useMemo(() => [...targets.values()], [targets]);
  const { jobs, skipped, problems, repeated, duplicates } = plan;
  const active = rows.filter((r) => r.enabled);
  const clashes = active.filter((r) => repeated.has(r.shotId));
  const blocked = clashes[0] ?? active.find((r) => problems.has(r.name));
  const found = useMemo(() => {
    const words = terms(query);
    return rows.filter((r) => {
      if (filter === "pending" && !problems.has(r.name)) return false;
      if (filter === "selected" && !r.enabled) return false;
      if (filter === "existing" && !duplicates.has(r.name)) return false;
      if (filter === "clash" && (!r.enabled || !repeated.has(r.shotId))) return false;
      if (!words.length) return true;
      return matches(
        [r.name, ...r.paths.map((p) => relativeFile(p, root, r.name))].join(" "),
        words,
        targets.get(r.shotId),
      );
    });
  }, [rows, targets, root, query, filter, problems, repeated, duplicates]);
  const { current, visible, list, page, go, navigate } = usePage(
    found,
    (r) => r.name,
    selected,
    setSelected,
  );
  const available = (row: ShotFolder) => {
    const prior = plan.used.get(row.shotId);
    return included(row).filter((path) => !prior?.has(path));
  };
  const eligible = new Set(found.filter((row) => row.shotId && available(row).length));
  const shown = new Set(found.filter((r) => r.enabled));
  const checked = found.filter((r) => r.enabled && eligible.has(r)).length;
  const all = checked > 0 && checked === eligible.size;

  function patch(row: ShotFolder, change: Partial<ShotFolder>) {
    setRows(rows.map((r) => (r === row ? { ...r, ...change } : r)));
    setSelected(row.name);
  }
  function reveal(row: ShotFolder) {
    update({ ...initialBrowse, selected: row.name });
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>("[data-focus]")?.focus());
  }

  return (
    <>
      <Tools
        name="搜索目录、镜头或文件"
        value={query}
        change={(query) => update({ ...view, query, selected: "" })}
        enter={() => go(0)}
      >
        <select
          aria-label="筛选目录"
          className={field}
          value={filter}
          onChange={(e) => update({ ...view, filter: e.target.value, selected: "" })}
        >
          <option value="all">全部目录 · {rows.length}</option>
          <option value="pending">待确认 · {problems.size}</option>
          <option value="clash">有冲突 · {clashes.length}</option>
          <option value="selected">已勾选 · {active.length}</option>
          <option value="existing">已导入 · {duplicates.size}</option>
        </select>
        <button
          className={action + " media-refresh"}
          onClick={scan}
          aria-label="更换目录"
          title="更换目录"
        >
          <FolderOpen size={15} />
          <span>更换目录</span>
        </button>
      </Tools>
      <div className="media-split">
        <div className="media-items">
          <div className="folder-pick-head">
            <label>
              <CheckBox
                label="勾选筛选结果中的已匹配项"
                checked={all}
                mixed={!!checked && !all}
                disabled={!eligible.size}
                change={() => setRows(rows.map((r) => (eligible.has(r) ? { ...r, enabled: !all } : r)))}
              />
              选择匹配项 <span>{eligible.size}</span>
            </label>
            {shown.size > 0 ? (
              <button
                className="vd-button is-quiet"
                title={"取消当前结果中 " + shown.size + " 个目录的勾选"}
                onClick={() => setRows(rows.map((r) => (shown.has(r) ? { ...r, enabled: false } : r)))}
              >
                {found.length === rows.length ? "取消全选" : "取消本组"}
              </button>
            ) : (
              <span>{found.length} 个目录</span>
            )}
          </div>
          <div
            ref={list}
            className="media-list folder-rows"
            role="list"
            aria-label="镜头目录"
            onKeyDown={navigate}
          >
            {visible.map((row, i) => {
              const target = targets.get(row.shotId);
              const exists = duplicates.has(row.name);
              const warning = problems.get(row.name);
              const count = available(row).length;
              const toggle = () => patch(row, { enabled: !row.enabled });
              return (
                <div
                  key={row.name}
                  className="media-link-row"
                  role="listitem"
                  aria-setsize={found.length}
                  aria-posinset={page * PAGE + i + 1}
                  data-current={current === row || undefined}
                >
                  <label>
                    <CheckBox label={"导入目录 " + row.name} checked={row.enabled} change={toggle} />
                  </label>
                  <button
                    data-focus={current === row || undefined}
                    aria-current={current === row || undefined}
                    title={row.name}
                    tabIndex={current === row ? 0 : -1}
                    onClick={() => setSelected(row.name)}
                    onKeyDown={(e) => {
                      if (e.code === "Space") {
                        e.preventDefault();
                        if (!e.repeat) toggle();
                      }
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        list.current
                          ?.closest(".media-split")
                          ?.querySelector<HTMLButtonElement>(".folder-target")
                          ?.focus();
                      }
                    }}
                  >
                    <Folder size={17} aria-hidden />
                    <span className="media-name">
                      <strong>{row.name}</strong>
                      <span className={warning ? "media-warning" : ""}>
                        {warning || (target ? folderSummary(row.name, target) : row.reason)}
                      </span>
                    </span>
                    <span>
                      {exists
                        ? "已导入"
                        : count === row.paths.length
                          ? count
                          : count + " / " + row.paths.length}
                    </span>
                  </button>
                </div>
              );
            })}
            {!visible.length && <p className="folder-empty">没有符合条件的目录</p>}
          </div>
          <Pager page={page} count={found.length} go={go} />
        </div>
        {current ? (
          <MappingDetail
            key={current.name}
            row={current}
            root={root}
            rows={rows}
            options={options}
            plan={plan}
            change={(changes) => patch(current, changes)}
            keep={() =>
              setRows(
                rows.map((r) =>
                  r !== current && r.shotId === current.shotId ? { ...r, enabled: false } : r,
                ),
              )
            }
          />
        ) : (
          <div className="media-detail folder-empty">
            <button className={action} onClick={() => update(initialBrowse)}>
              显示全部目录
            </button>
          </div>
        )}
      </div>
      <footer className="media-footer">
        <span role="status">
          {active.length
            ? "已选 " + active.length + " 个目录 · " + jobs.length + " 个新版本"
            : duplicates.size === rows.length
              ? "所选素材已全部导入"
              : "请勾选要导入的目录"}
          {skipped > 0 ? " · 跳过 " + skipped + " 个重复文件" : ""}
          {loose > 0 ? " · 忽略 " + loose + " 个散放文件" : ""}
        </span>
        <div>
          {blocked && (
            <button className="vd-button is-quiet media-warning" onClick={() => reveal(blocked)}>
              {repeated.size ? "解决冲突" : "处理待确认项"}
              <ArrowRight size={14} />
            </button>
          )}
          <button className={primary} disabled={!jobs.length || !!blocked} onClick={preflight}>
            预检导入
          </button>
        </div>
      </footer>
    </>
  );
}

function Review({
  project,
  preview,
  targets,
  adjust,
  apply,
  root,
  busy,
}: {
  root: string;
  busy: boolean;
  project: Project;
  preview: Preview;
  targets: TargetMap;
  adjust: () => void;
  apply: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [selected, setSelected] = useState("");
  const entries = useMemo(() => previewImports(project, preview.batch), [project, preview]);
  const names = useMemo(() => new Set(entries.map((entry) => entry.shotId)), [entries]);
  const pictures = entries.filter((entry) => entry.slot === "picture").length;
  const reused = entries.filter((entry) => entry.reused).length;
  const words = terms(query);
  const found = entries.filter(
    (entry) =>
      (filter === "all" || entry.slot === filter || (filter === "reuse" && entry.reused)) &&
      matches(entry.asset.source_path + " " + entry.label, words, targets.get(entry.shotId)),
  );
  const { current, visible, list, page, go, navigate } = usePage(
    found,
    (item) => item.asset.source_path,
    selected,
    setSelected,
  );
  const detail = useRef<HTMLDivElement>(null);
  const name = current && targets.get(current.shotId);
  const show = () =>
    detail.current?.querySelector<HTMLButtonElement>(".media-start,.media-player button")?.click();
  useLayoutEffect(() => {
    if (detail.current) detail.current.scrollTop = 0;
  }, [current]);

  return (
    <>
      <Tools
        name="搜索预检文件或镜头"
        value={query}
        change={(v) => {
          setSelected("");
          setQuery(v);
        }}
        enter={() => go(0)}
      >
        <select
          className={field}
          aria-label="筛选预检结果"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setSelected("");
          }}
        >
          <option value="all">全部版本 · {entries.length}</option>
          <option value="picture">画面 · {pictures}</option>
          <option value="voice">配音 · {entries.length - pictures}</option>
          <option value="reuse">复用素材 · {reused}</option>
        </select>
      </Tools>
      <div className="media-split">
        <div className="media-items">
          <div
            ref={list}
            className="media-list"
            role="listbox"
            aria-label="导入预检"
            onKeyDown={(e) => {
              if (e.code === "Space" || e.key === "Enter") {
                e.preventDefault();
                if (!e.repeat) show();
                return;
              }
              navigate(e);
            }}
          >
            {visible.map((entry, i) => {
              const { asset, shotId } = entry;
              const target = targets.get(shotId)!;
              const file = relativeFile(asset.source_path, root).replace(/^[^/]+\//, "");
              return (
                <button
                  key={asset.source_path}
                  role="option"
                  aria-selected={entry === current}
                  data-focus={entry === current || undefined}
                  tabIndex={entry === current ? 0 : -1}
                  aria-posinset={page * PAGE + i + 1}
                  aria-setsize={found.length}
                  onClick={() => setSelected(asset.source_path)}
                  onDoubleClick={show}
                  title={asset.source_path}
                >
                  <MediaCover asset={asset} />
                  <span className="media-name">
                    <strong>{file}</strong>
                    <span>{targetName(target)}</span>
                  </span>
                  <span>
                    {slotName(entry.slot)} {entry.label}
                  </span>
                </button>
              );
            })}
            {!visible.length && <p className="folder-empty">没有符合条件的文件</p>}
          </div>
          <Pager page={page} count={found.length} go={go} />
        </div>
        <div className="media-detail" ref={detail}>
          {current && name && (
            <>
              <MediaMonitor key={current.asset.source_path + String(busy)} asset={current.asset} />
              <div className="media-meta">
                <h3>{current.asset.file_name}</h3>
                <p>
                  {dimensions(current.asset)}
                  {current.reused && " · 复用素材"}
                </p>
                <p className="media-path" title={current.asset.source_path} data-selectable>
                  {relativeFile(current.asset.source_path, root)}
                </p>
              </div>
              <div className="folder-route">
                <span>目标镜头</span>
                <strong>
                  {targetName(name)} · {name.sceneTitle}
                </strong>
                <span>新增版本</span>
                <strong>
                  {slotName(current.slot)} {current.label}
                </strong>
                <span>导入后</span>
                <strong>
                  {current.automatic
                    ? "自动选用 " + current.label
                    : current.selected
                      ? "选用 " + current.selected
                      : "保持未选用"}
                </strong>
              </div>
            </>
          )}
        </div>
      </div>
      <footer className="media-footer">
        <span>
          {names.size} 镜 · {pictures} 画面 · {entries.length - pictures} 配音
          {preview.skipped ? " · 已跳过 " + preview.skipped + " 个重复文件" : ""}
        </span>
        <div>
          <button className={action} onClick={adjust}>
            调整映射
          </button>
          <button className={primary} onClick={apply}>
            确认导入 {entries.length} 个版本
          </button>
        </div>
      </footer>
    </>
  );
}

type Session = { project: Project; serial: number };

function FolderSession({ session, ...props }: MediaPanelProps & { session: Session }) {
  const { project, serial } = session;
  const episode = project.episodes.find((e) => e.id === project.active_episode_id);
  const targets = useMemo(
    () => new Map(destinations(project).map((item) => [item.id, item])),
    [project],
  );
  const [{ root, loose, revision }, setSource] = useState({ root: "", loose: 0, revision: 0 });
  const [rows, setRows] = useState<ShotFolder[]>([]);
  const [view, update] = useState<Browse>(initialBrowse);
  const [preview, setPreview] = useState<Preview | null>(null);
  const { busy, status, run, setError } = useMediaTask();
  const fieldset = useRef<HTMLFieldSetElement>(null);
  // Replacing a disabled step or removing a filtered row can leave focus on
  // the document. Keep the keyboard within the current step of this dialog.
  useLayoutEffect(() => {
    const shell = fieldset.current;
    if (!shell || busy || document.activeElement !== document.body) return;
    const focus =
      shell.querySelector<HTMLElement>("[data-focus]") ??
      shell.querySelector<HTMLElement>(".media-tools input,.folder-start button");
    focus?.focus();
  });

  function active(alive: () => boolean) {
    if (!alive()) return false;
    const state = useWorkbenchStore.getState();
    if (state.documentSerial !== serial || state.project !== project)
      throw Error("工程已变化，请重新选择目录。");
    if (state.busyLabel) throw Error("请等待当前任务结束后重试。");
    return true;
  }
  const scan = () =>
    run("选择镜头父目录…", async (alive, report) => {
      const folder = await open({
        directory: true,
        multiple: false,
        title: "选择包含各镜头子文件夹的父目录",
      });
      if (!folder || typeof folder !== "string" || !active(alive)) return;
      report("正在读取镜头目录…");
      const result = await invoke<FolderScan>("list_shot_folders", { folder });
      if (!active(alive)) return;
      setRows(suggestFolders(project, result));
      update({ ...initialBrowse });
      setSource({ root: folder, loose: result.loose, revision: revision + 1 });
    });
  const preflight = () =>
    run("准备核对素材…", async (alive, report) => {
      const { jobs, skipped } = importList(project, rows);
      const assets: Asset[] = [];
      for (let i = 0; i < jobs.length; i += 8) {
        if (!active(alive)) return;
        const chunk = jobs.slice(i, i + 8);
        report(
          "读取媒体参数 " +
            (i + 1) +
            "–" +
            (i + chunk.length) +
            " / " +
            jobs.length +
            " · " +
            basename(chunk[0].path),
        );
        const files = await probePaths(chunk.map((job) => job.path));
        if (!active(alive)) return;
        if (!Array.isArray(files) || files.length !== chunk.length)
          throw Error("媒体读取不完整，请重新预检。");
        assets.push(...files);
      }
      if (active(alive)) setPreview({ batch: prepareImports(project, jobs, assets), skipped });
    });
  const apply = () =>
    run("重新检查素材状态…", async (alive, report) => {
      if (!preview || !active(alive)) return;
      const { batch } = preview;
      const assets = batch.map((item) => item.asset);
      const missing = await invoke<string[]>("missing_assets", { project: { ...project, assets } });
      if (!active(alive)) return;
      if (!Array.isArray(missing) || missing.length) {
        const name = Array.isArray(missing) && assets.find((a) => a.id === missing[0])?.source_path;
        throw Error(
          (name ? "「" + relativeFile(name, root) + "」" : "文件") +
            "已丢失，整批未修改。请返回并重新扫描。",
        );
      }
      for (let i = 0; i < batch.length; i += 8) {
        if (!active(alive)) return;
        const chunk = batch.slice(i, i + 8);
        report("最终核对 " + (i + 1) + "–" + (i + chunk.length) + " / " + batch.length);
        const fresh = await probePaths(
          chunk.map(({ asset }) => asset.source_path),
          { metadataOnly: true },
        );
        if (!active(alive)) return;
        verifyImports(chunk, fresh);
      }
      if (!active(alive)) return;
      const state = useWorkbenchStore.getState();
      state.importShotAssets(batch);
      state.showToast(
        "success",
        "已为 " +
          new Set(batch.map((item) => item.shotId)).size +
          " 镜添加 " +
          batch.length +
          " 个版本，可一次撤销",
      );
      props.close();
    });
  return (
    <MediaPanel
      {...props}
      title={title}
      summary={
        <span title={root}>
          {preview ? "导入预检" : episode?.title || "当前集"}
          {root && " · " + basenameRoot(root)}
        </span>
      }
    >
      {status}
      <fieldset
        disabled={!!busy}
        className="media-library folder-import"
        ref={fieldset}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.code === "KeyF" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const input =
              fieldset.current?.querySelector<HTMLInputElement>(".folder-picker input") ??
              fieldset.current?.querySelector<HTMLInputElement>(".media-tools input");
            input?.focus();
            input?.select();
          }
        }}
      >
        {preview ? (
          <Review
            project={project}
            root={root}
            busy={!!busy}
            preview={preview}
            targets={targets}
            adjust={() => {
              setError("");
              setPreview(null);
            }}
            apply={apply}
          />
        ) : rows.length ? (
          <Mapping
            view={view}
            update={update}
            key={revision}
            root={root}
            loose={loose}
            project={project}
            targets={targets}
            rows={rows}
            setRows={(next) => {
              setError("");
              setRows(next);
            }}
            scan={scan}
            preflight={preflight}
          />
        ) : (
          <Start root={root} loose={loose} anyShots={!!targets.size} scan={scan} />
        )}
      </fieldset>
    </MediaPanel>
  );
}

export function FolderImport(props: MediaPanelProps) {
  const project = useWorkbenchStore((s) => s.project);
  const serial = useWorkbenchStore((s) => s.documentSerial);
  const [session, setSession] = useState<Session>({ project, serial });
  // Unmount and cancel the entire scan on replacement, including a reload
  // of the same project id. Old directory choices must not follow a new edit.
  if (session.project !== project || session.serial !== serial)
    return (
      <MediaPanel {...props} title={title}>
        <div className="folder-empty">
          <p role="alert">工程已变化，之前的目录选择已清除。</p>
          <button className={primary} onClick={() => setSession({ project, serial })}>
            重新开始
          </button>
        </div>
      </MediaPanel>
    );
  return <FolderSession session={session} {...props} />;
}
