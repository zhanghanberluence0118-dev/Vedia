import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  MapPin,
  Minus,
  Music2,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  compareCuts,
  cutShotCode,
  cutSummary,
  duplicateCutName,
  indexCut,
  sameCut,
  searchChanges,
  type Change,
  type CutEntry,
  type CutIndex,
} from "../lib/cuts";
import { formatTimecode } from "../lib/time";
import { indexAssets, useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import { toPlayableUrl } from "../lib/api";
import type { Asset, BgmClip, Episode, EpisodeCut, Project } from "../types/vedia";
import { Modal } from "./Modal";
import { DeferredDialog } from "./DeferredDialog";
import { LibraryThumbnail } from "./LibraryControls";
import "../styles/cuts.css";

const loadPreview = () => import("./EpisodeCutPreview");
const labels = ["全部", "新增", "移除", "修改"] as const;
type Filter = (typeof labels)[number];
type AssetMap = ReadonlyMap<string, Asset>;
type Action = "rename" | "restore" | "delete";
type Pending = { kind: Action; cut: EpisodeCut; episode: Episode; trigger: HTMLElement };
type Playback = {
  cut: EpisodeCut | null;
  time: number;
  trigger: HTMLElement;
  project: Project;
  pair?: readonly [EpisodeCut, EpisodeCut | null];
};
type Preview = (cut: EpisodeCut | null, time: number, trigger: HTMLElement) => void;
const schemesPerPage = 14;
const changesPerPage = 20;
const date = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const timeLabel = (value: string) =>
  Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : "";
const number = (n: number) => String(n).padStart(2, "0");
const total = (content: Episode | EpisodeCut) => {
  const stats = cutSummary(content);
  return stats.count + " 镜 · " + formatTimecode(stats.duration);
};
const composing = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;

function SaveName({
  cuts,
  save,
  disabled,
}: {
  cuts: EpisodeCut[];
  save: (text: string) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState("");
  const errorId = useId();
  const duplicate = duplicateCutName(cuts, text);
  const blocked = !text.trim() || duplicate || disabled;
  const submit = () => {
    if (!blocked) {
      save(text.trim());
      setText("");
    }
  };

  return (
    <div className="cuts-save">
      <div>
        <input
          aria-label="方案名称"
          maxLength={60}
          value={text}
          disabled={disabled}
          placeholder="方案名称"
          autoComplete="off"
          onChange={(e) => setText(e.currentTarget.value)}
          aria-invalid={duplicate}
          aria-describedby={duplicate ? errorId : undefined}
          onKeyDown={(e) => {
            if (composing(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              if (!e.repeat) submit();
            }
            if (e.key === "Escape" && text) {
              e.preventDefault();
              setText("");
            }
          }}
        />
        {duplicate && (
          <span role="alert" id={errorId}>
            该方案名已存在
          </span>
        )}
      </div>
      <button
        className={"vd-button" + (blocked ? "" : " is-primary")}
        disabled={blocked}
        onClick={submit}
      >
        保存当前为方案
      </button>
    </div>
  );
}

function Steps({
  label,
  start,
  size,
  count,
  go,
}: {
  label: string;
  start: number;
  size: number;
  count: number;
  go: (start: number) => void;
}) {
  if (count <= size) return null;
  const page = Math.floor(start / size);
  return (
    <div className="cuts-steps">
      <button
        className="vd-icon"
        disabled={!page}
        aria-label={label + "上一页"}
        onClick={() => go(start - size)}
      >
        <ChevronLeft aria-hidden size={14} />
      </button>
      <span>
        {page + 1} / {Math.ceil(count / size)}
      </span>
      <button
        className="vd-icon"
        disabled={start + size >= count}
        aria-label={label + "下一页"}
        onClick={() => go(start + size)}
      >
        <ChevronRight aria-hidden size={14} />
      </button>
    </div>
  );
}

function Find({
  name,
  query,
  update,
  finish,
  enter,
}: {
  name: string;
  query: string;
  update: (q: string) => void;
  finish: () => void;
  enter: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus(), []);
  return (
    <div className="cuts-find">
      <Search size={14} aria-hidden />
      <input
        ref={input}
        data-cut-find
        type="search"
        value={query}
        placeholder={name === "查找变化" ? "台词、文件名或 #镜头序号" : name}
        aria-label={name}
        autoComplete="off"
        onChange={(e) => update(e.target.value)}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            if (query) update("");
            else finish();
          }
          if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            enter();
          }
        }}
      />
      <button className="vd-icon" aria-label={"结束" + name} onClick={finish}>
        <X aria-hidden size={14} />
      </button>
    </div>
  );
}

function CutList({
  cuts: found,
  selected,
  choose,
  act,
  preview,
  disabled,
  query,
  setQuery,
}: {
  cuts: EpisodeCut[];
  selected: EpisodeCut;
  choose: (id: string) => void;
  act: (kind: Action, el: HTMLElement) => void;
  preview: Preview;
  disabled: boolean;
  query: string | null;
  setQuery: (q: string | null) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLButtonElement>(null);
  const focus = useRef(false);
  const index = found.indexOf(selected);
  const first = Math.floor(Math.max(0, index) / schemesPerPage) * schemesPerPage;
  function go(to: number) {
    const cut = found[Math.max(0, Math.min(found.length - 1, to))];
    if (!cut) return;
    if (cut === selected) {
      list.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
      return;
    }
    focus.current = true;
    choose(cut.id);
  }
  useLayoutEffect(() => {
    const active = list.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (focus.current) active?.focus();
    else active?.scrollIntoView({ block: "nearest", inline: "nearest" });
    focus.current = false;
  }, [selected, first, query]);
  useLayoutEffect(() => {
    const view = list.current;
    if (!view) return;
    // A narrow window turns the column into a horizontal list. Keep the
    // selected item in its own viewport without moving a focused search.
    const observer = new ResizeObserver(() => {
      const row = view.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!row) return;
      const box = view.getBoundingClientRect(),
        item = row.getBoundingClientRect();
      const x = item.left - box.left,
        y = item.top - box.top;
      if (x < 0 || x + item.width > view.clientWidth)
        view.scrollLeft += x - (view.clientWidth - item.width) / 2;
      if (y < 0 || y + item.height > view.clientHeight)
        view.scrollTop += y - (view.clientHeight - item.height) / 2;
    });
    observer.observe(view);
    return () => observer.disconnect();
  }, []);

  function keydown(e: KeyboardEvent<HTMLButtonElement>, at: number) {
    if (composing(e) || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const nav: Record<string, number> = {
      ArrowUp: at - 1,
      ArrowLeft: at - 1,
      ArrowDown: at + 1,
      ArrowRight: at + 1,
      Home: 0,
      End: found.length - 1,
      PageDown: at + schemesPerPage,
      PageUp: at - schemesPerPage,
    };
    if (typeof nav[e.key] === "number") {
      e.preventDefault();
      go(nav[e.key]);
      return;
    }
    if (e.code === "Space" || e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      if (found[at] === selected) preview(found[at], 0, e.currentTarget);
      else go(at);
      return;
    }
    if (found[at] !== selected || disabled || e.repeat) return;
    if (e.key === "F2" || e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      act(e.key === "F2" ? "rename" : "delete", e.currentTarget);
    }
  }
  function finish() {
    setQuery(null);
    requestAnimationFrame(() => search.current?.focus());
  }
  return (
    <section aria-label="已存方案" className="cuts-nav">
      <div className="cuts-list-head">
        {query !== null ? (
          <Find name="查找方案" query={query} update={setQuery} finish={finish} enter={() => go(0)} />
        ) : (
          <>
            <h3>本集方案 · {found.length}</h3>
            <Steps label="方案" start={first} size={schemesPerPage} count={found.length} go={go} />
            <button
              className="vd-icon"
              ref={search}
              data-cut-find
              aria-label="查找方案"
              onClick={() => setQuery("")}
            >
              <Search aria-hidden size={15} />
            </button>
          </>
        )}
      </div>
      <div className="cuts-list" ref={list}>
        {found.slice(first, first + schemesPerPage).map((cut, i) => {
          const active = cut.id === selected.id;
          return (
            <button
              key={cut.id}
              aria-pressed={active}
              aria-keyshortcuts={active ? "Enter Space F2 Delete Backspace" : undefined}
              tabIndex={active || (index < 0 && i === 0) ? 0 : -1}
              title={cut.name}
              onClick={() => choose(cut.id)}
              onDoubleClick={(e) => preview(cut, 0, e.currentTarget)}
              onKeyDown={(e) => keydown(e, first + i)}
            >
              <strong>{cut.name}</strong>
              <span>{total(cut)}</span>
              <time dateTime={cut.created_at}>{timeLabel(cut.created_at)}</time>
            </button>
          );
        })}
        {!found.length && <p>没有找到方案</p>}
      </div>
      {query !== null && (
        <Steps label="方案" start={first} size={schemesPerPage} count={found.length} go={go} />
      )}
    </section>
  );
}

function Cover({ asset }: { asset?: Asset }) {
  const url = asset?.thumbnail_path || (asset?.kind === "image" ? asset.source_path : null);
  return (
    <span className={"cuts-frame" + (asset?.kind === "audio" ? " is-audio" : "")}>
      <LibraryThumbnail
        url={toPlayableUrl(url)}
        fallback={
          asset?.kind === "audio" ? (
            <Music2 aria-hidden size={18} />
          ) : (
            <Clapperboard aria-hidden size={19} />
          )
        }
      />
    </span>
  );
}

function Strip({
  view,
  cut,
  assets,
  preview,
}: {
  view: CutIndex;
  cut: EpisodeCut | null;
  assets: AssetMap;
  preview: Preview;
}) {
  const images = view.shots.filter((e) => e.picture);
  if (!images.length) return null;
  const count = Math.min(4, images.length);
  const visible = Array.from(
    { length: count },
    (_, i) => images[Math.round((i * (images.length - 1)) / Math.max(1, count - 1))],
  );
  return (
    <div className="cuts-strip">
      {visible.map((row) => (
        <button
          key={row.shot.id}
          title={row.shot.title}
          aria-label={"从第 " + row.ordinal + " 镜预览" + (cut ? "方案" : "当前剪辑")}
          onClick={(e) => preview(cut, row.start, e.currentTarget)}
        >
          <Cover asset={assets.get(row.picture!.asset_id)} />
          <span>
            {number(row.ordinal)} · {row.shot.title}
          </span>
        </button>
      ))}
    </div>
  );
}

function Side({
  entry,
  asset,
  cut,
  source,
  preview,
}: {
  entry?: CutEntry;
  asset?: Asset;
  cut: EpisodeCut | null;
  source: string;
  preview: Preview;
}) {
  if (!entry || !asset) return <span className="cuts-no-source">—</span>;
  return (
    <button
      className="cuts-source"
      title={asset.file_name}
      aria-label={
        "从" +
        source +
        "第 " +
        entry.ordinal +
        " 镜开始预览" +
        (asset.kind === "audio" ? "（配音）" : "")
      }
      onClick={(e) => preview(cut, entry.start, e.currentTarget)}
    >
      <Cover asset={asset} />
      <span>{asset.file_name}</span>
    </button>
  );
}

type CompareProps = {
  selected: EpisodeCut;
  target: EpisodeCut | null;
  assets: AssetMap;
  preview: Preview;
  jump: (shotId: string) => void;
};
type ResultProps = CompareProps & { leftDuration: number; rightDuration: number };

function MusicCues({
  music: { from, to },
  leftDuration,
  rightDuration,
  selected,
  target,
  preview,
}: Omit<ResultProps, "assets" | "jump"> & { music: NonNullable<Change["music"]> }) {
  const moved = from && to && from.timeline_start_us !== to.timeline_start_us;
  function cue(clip: BgmClip, right: boolean) {
    const start = clip.timeline_start_us;
    const time = formatTimecode(start);
    if (start >= (right ? rightDuration : leftDuration)) return <span>{time}（超出片尾）</span>;
    return (
      <button
        className="cuts-cue"
        aria-label={"预览" + (moved && right ? "右侧" : "") + "配乐「" + clip.label + "」"}
        title="从配乐起点预览"
        onClick={(e) => preview(right ? target : selected, start, e.currentTarget)}
      >
        <Play aria-hidden size={11} fill="currentColor" />
        {time}
      </button>
    );
  }
  return (
    <div className="cuts-time">
      <span>起点</span>
      {moved ? (
        <>
          {cue(from, false)}
          <ArrowRight aria-hidden size={12} />
          {cue(to, true)}
        </>
      ) : from && (!to || from.timeline_start_us < leftDuration) ? (
        cue(from, false)
      ) : (
        to && cue(to, true)
      )}
    </div>
  );
}

function Difference({
  change,
  selected,
  target,
  assets,
  preview,
  jump,
  leftDuration,
  rightDuration,
}: ResultProps & { change: Change }) {
  const { from, to, type, music } = change;
  const entry = to ?? from;
  const cards = (["picture", "voice"] as const).filter(
    (slot) => from?.[slot]?.id !== to?.[slot]?.id || from?.[slot]?.asset_id !== to?.[slot]?.asset_id,
  );
  const cue = from ?? to;
  const times =
    from && to && from.start !== to.start ? (
      <>
        {formatTimecode(from.start)}
        <ArrowRight aria-hidden size={12} />
        {formatTimecode(to.start)}
      </>
    ) : (
      entry && formatTimecode(entry.start)
    );
  const Icon = type === "新增" ? Plus : type === "移除" ? Minus : Pencil;
  return (
    <article className="cuts-change">
      <div className="cuts-change-title">
        <span className="cuts-kind">
          <Icon aria-hidden size={13} />
          {type}
        </span>
        <strong title={change.title}>{entry?.shot.title || change.title}</strong>
        {!target && to && (
          <button className="vd-button is-quiet" onClick={() => jump(to.shot.id)}>
            <MapPin aria-hidden size={13} />
            定位镜头
          </button>
        )}
      </div>
      {music && (
        <MusicCues
          music={music}
          leftDuration={leftDuration}
          rightDuration={rightDuration}
          selected={selected}
          target={target}
          preview={preview}
        />
      )}
      {entry && cue && (
        <div className="cuts-time">
          <span title={entry.scene.title}>{cutShotCode(entry)}</span>
          {cards.length ? (
            times
          ) : (
            <button
              className="cuts-cue"
              aria-label={"从" + (from ? "左侧方案" : "右侧剪辑") + "第 " + cue.ordinal + " 镜开始预览"}
              title="从这里预览"
              onClick={(e) => preview(from ? selected : target, cue.start, e.currentTarget)}
            >
              <Play aria-hidden size={11} fill="currentColor" />
              {times}
            </button>
          )}
        </div>
      )}
      {cards.map((slot) => {
        const left = from?.[slot],
          right = to?.[slot];
        return (
          <div key={slot} className="cuts-sources">
            <Side
              source="左侧方案"
              entry={from}
              asset={left && assets.get(left.asset_id)}
              cut={selected}
              preview={preview}
            />
            <Side
              source="右侧剪辑"
              entry={to}
              asset={right && assets.get(right.asset_id)}
              cut={target}
              preview={preview}
            />
          </div>
        );
      })}
      {change.details.map((line, i) => (
        <p key={i} className={line.startsWith("台词 ") ? "cuts-dialogue" : undefined}>
          {line}
        </p>
      ))}
    </article>
  );
}

function Differences({ changes, ...props }: ResultProps & { changes: Change[] }) {
  const [filter, setFilter] = useState<Filter>("全部");
  const [query, setQuery] = useState<string | null>(null);
  const [start, setStart] = useState(0);
  const search = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const matches = useMemo(
    () => searchChanges(changes, query ?? "", props.assets),
    [changes, query, props.assets],
  );
  const rows = query !== null || filter === "全部" ? matches : matches.filter((c) => c.type === filter);
  const at = Math.min(
    start,
    Math.floor(Math.max(0, rows.length - 1) / changesPerPage) * changesPerPage,
  );
  useLayoutEffect(() => {
    const view = body.current;
    if (!view) return;
    view.scrollTop = 0;
    // Very short windows scroll the whole comparison in one parent.
    if (document.activeElement === view) view.scrollIntoView({ block: "start" });
  }, [at, query, filter]);
  function finish() {
    setQuery(null);
    setStart(0);
    requestAnimationFrame(() => search.current?.focus());
  }
  function go(n: number) {
    setStart(Math.max(0, n));
    body.current?.focus({ preventScroll: true });
  }
  return (
    <>
      <div className="cuts-filters">
        {query !== null ? (
          <Find
            name="查找变化"
            query={query}
            update={(text) => {
              setQuery(text);
              setStart(0);
            }}
            finish={finish}
            enter={() => body.current?.focus()}
          />
        ) : (
          <>
            <div className="cuts-segments">
              {labels.map((label) => (
                <button
                  key={label}
                  aria-pressed={filter === label}
                  onClick={() => {
                    setFilter(label);
                    setStart(0);
                  }}
                >
                  {label}{" "}
                  <span>
                    {label === "全部" ? changes.length : changes.filter((c) => c.type === label).length}
                  </span>
                </button>
              ))}
            </div>
            <button
              className="vd-icon"
              ref={search}
              data-cut-find
              aria-label="查找变化"
              title="查找变化"
              onClick={() => setQuery("")}
            >
              <Search aria-hidden size={15} />
            </button>
          </>
        )}
      </div>
      <div
        ref={body}
        className="cuts-diffs"
        role="region"
        aria-label="剪辑变化"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
          if (e.key === "PageDown" && at + changesPerPage < rows.length) {
            e.preventDefault();
            go(at + changesPerPage);
          }
          if (e.key === "PageUp" && at > 0) {
            e.preventDefault();
            go(at - changesPerPage);
          }
        }}
      >
        {rows.slice(at, at + changesPerPage).map((change, i) => (
          <Difference key={at + i} change={change} {...props} />
        ))}
        {!rows.length && (
          <p className="cuts-none" role="status">
            {query ? "没有匹配的变化" : "没有这类变化"}
          </p>
        )}
      </div>
      <Steps label="变化" start={at} count={rows.length} size={changesPerPage} go={go} />
    </>
  );
}

function Compare({
  cuts,
  chooseTarget,
  current,
  episode,
  ...props
}: CompareProps & {
  cuts: EpisodeCut[];
  chooseTarget: (id: string) => void;
  current: CutIndex;
  episode: Episode;
}) {
  const { selected, target, preview, assets } = props;
  const base = useMemo(() => indexCut(selected), [selected]);
  const right = useMemo(() => (target ? indexCut(target) : current), [target, current]);
  const changes = useMemo(() => compareCuts(base, right), [base, right]);
  return (
    <>
      <div className="cuts-sides">
        <div>
          <strong title={selected.name}>{selected.name}</strong>
          <span>{total(selected)}</span>
          <button
            className="vd-icon"
            aria-label="预览左侧方案"
            title="预览左侧方案"
            disabled={!base.duration}
            onClick={(e) => preview(selected, 0, e.currentTarget)}
          >
            <Play aria-hidden size={14} fill="currentColor" />
          </button>
        </div>
        <ArrowRight aria-hidden className="cuts-arrow" size={16} />
        <div>
          <label>
            <select
              aria-label="对比目标"
              value={target?.id ?? ""}
              onChange={(e) => chooseTarget(e.target.value)}
            >
              <option value="">当前剪辑</option>
              {cuts
                .filter((c) => c.id !== selected.id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
            <ChevronDown aria-hidden size={14} />
          </label>
          <span>{total(target ?? episode)}</span>
          <button
            className="vd-icon"
            aria-label="预览右侧剪辑"
            title="预览右侧剪辑"
            disabled={!right.duration}
            onClick={(e) => preview(target, 0, e.currentTarget)}
          >
            <Play aria-hidden size={14} fill="currentColor" />
          </button>
        </div>
      </div>
      {changes.length ? (
        <Differences
          key={selected.id + " / " + (target?.id ?? "")}
          changes={changes}
          leftDuration={base.duration}
          rightDuration={right.duration}
          {...props}
        />
      ) : (
        <div className="cuts-match">
          <Strip view={base} cut={selected} assets={assets} preview={preview} />
          <h3>两个版本的剪辑内容一致</h3>
          {base.duration > 0 && (
            <button className="vd-button" onClick={(e) => preview(selected, 0, e.currentTarget)}>
              <Play aria-hidden size={13} fill="currentColor" />
              预览完整方案
            </button>
          )}
        </div>
      )}
    </>
  );
}

function CutAction({
  pending,
  cuts,
  apply,
  cancel,
  disabled,
}: {
  pending: Pending;
  cuts: EpisodeCut[];
  apply: (name: string) => void;
  cancel: () => void;
  disabled: boolean;
}) {
  const { kind, cut } = pending;
  const detailId = useId();
  const rename = kind === "rename",
    remove = kind === "delete";
  const [name, setName] = useState(cut.name);
  const duplicate = rename && duplicateCutName(cuts, name, cut.id);
  const blocked = disabled || (rename && (!name.trim() || duplicate || name.trim() === cut.name));
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const heading = rename
    ? "重命名方案"
    : remove
      ? "删除「" + cut.name + "」？"
      : "恢复「" + cut.name + "」？";
  useLayoutEffect(() => {
    if (rename) {
      input.current?.focus();
      input.current?.select();
    } else back.current?.focus();
  }, [rename]);
  return (
    <div className="cuts-overlay">
      <section
        className="vd-glass cuts-action"
        role={rename ? "dialog" : "alertdialog"}
        aria-modal="true"
        aria-label={heading}
        aria-describedby={rename ? undefined : detailId}
      >
        <h2>{heading}</h2>
        {rename ? (
          <div>
            <input
              ref={input}
              aria-label="新的方案名称"
              value={name}
              maxLength={60}
              aria-invalid={duplicate}
              aria-describedby={duplicate ? detailId : undefined}
              onChange={(e) => setName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !composing(e)) {
                  e.preventDefault();
                  if (!e.repeat && !blocked) apply(name.trim());
                }
              }}
            />
            {duplicate && (
              <p className="cuts-error" role="alert" id={detailId}>
                该方案名已存在
              </p>
            )}
          </div>
        ) : (
          <p id={detailId}>
            {remove
              ? "当前剪辑和原始素材都会保留。删除后可撤销。"
              : "分镜、版本、配乐和批注都会恢复。若当前剪辑尚未保存为方案，会自动保留一份恢复前的方案。"}
          </p>
        )}
        <div className="vd-modal-actions">
          <button ref={back} className="vd-button" onClick={cancel}>
            取消
          </button>
          <button
            className={"vd-button " + (remove ? "is-danger" : "is-primary")}
            disabled={blocked}
            onClick={() => apply(name.trim())}
          >
            {rename ? "保存名称" : remove ? "确认删除方案" : "确认恢复"}
          </button>
        </div>
      </section>
    </div>
  );
}

export function EpisodeCuts({
  episode,
  close,
  reset,
}: {
  episode: Episode;
  close: () => void;
  reset: () => void;
}) {
  const project = useStore((s) => s.project);
  const serial = useStore((s) => s.documentSerial);
  const busy = useStore((s) => !!s.busyLabel);
  const opened = useRef(serial);
  const assets = indexAssets(project.assets);
  const cuts = episode.cuts ?? [];
  const [id, setId] = useState(cuts[0]?.id ?? "");
  const [to, setTarget] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [action, setAction] = useState<Pending | null>(null);
  const [player, setPlayer] = useState<Playback | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const focus = useRef<HTMLElement | "selected" | null>(null);
  const selected = cuts.find((c) => c.id === id) ?? cuts[0];
  const target = cuts.find((c) => c.id === to && c !== selected) ?? null;
  const found = useMemo(() => {
    const words = query?.trim().normalize("NFKC").toLowerCase().split(/\s+/);
    return words?.[0]
      ? cuts.filter((c) => words.every((w) => c.name.normalize("NFKC").toLowerCase().includes(w)))
      : cuts;
  }, [cuts, query]);
  const hidden = !!selected && query !== null && !found.includes(selected);
  const current = useMemo(
    () => indexCut({ scenes: episode.scenes, bgm_clips: episode.bgm_clips }),
    [episode.scenes, episode.bgm_clips],
  );
  const unchanged = useMemo(
    () => !!selected && sameCut(episode, selected),
    [selected, episode.scenes, episode.bgm_clips],
  );
  const available = (saved: Episode) => {
    const s = useStore.getState();
    return (
      s.documentSerial === opened.current &&
      !s.busyLabel &&
      s.project.episodes.find((e) => e.id === s.project.active_episode_id) === saved
    );
  };
  function choose(next: string) {
    setId(next);
    // Keep a chosen reference while browsing several alternatives. Choosing
    // the reference itself reverses the comparison.
    if (next === target?.id) setTarget(selected.id);
  }
  function save(name: string) {
    if (!available(episode) || duplicateCutName(cuts, name)) return;
    const result = useStore.getState().saveCut(name);
    if (result) {
      setQuery(null);
      setTarget("");
      focus.current = "selected";
      setId(result);
    }
  }
  function cancel() {
    focus.current = action?.trigger ?? "selected";
    setAction(null);
  }
  function act(kind: Action, trigger: HTMLElement) {
    if (!selected || hidden || !available(episode)) return;
    setAction({ kind, cut: selected, episode, trigger });
  }
  function apply(name: string) {
    if (!action || !available(action.episode) || action.cut !== selected) {
      cancel();
      return;
    }
    const state = useStore.getState();
    const { kind } = action;
    if (kind === "delete") {
      const index = cuts.indexOf(selected);
      state.deleteCut(selected.id);
      setQuery(null);
      setTarget("");
      setId((cuts[index + 1] ?? cuts[index - 1])?.id ?? "");
      focus.current = "selected";
      setAction(null);
    } else if (kind === "restore" && !unchanged) {
      state.restoreCut(selected.id);
      reset();
      close();
      state.showToast("success", "已恢复「" + selected.name + "」，可撤销");
    } else if (
      kind === "rename" &&
      name &&
      name !== selected.name &&
      !duplicateCutName(cuts, name, selected.id)
    ) {
      state.renameCut(selected.id, name);
      setQuery(null);
      cancel();
    }
  }
  function jump(shotId: string) {
    if (!available(episode)) return;
    reset();
    useStore.getState().selectShot(shotId);
    close();
  }
  const preview: Preview = (cut, time, trigger) => {
    if (action || !available(episode) || time < 0 || time >= cutSummary(cut ?? episode).duration)
      return;
    const compare =
      selected &&
      (cut === selected || cut === target) &&
      (target ? !sameCut(selected, target) : !unchanged);
    const other = cut === selected ? target : selected;
    const pair =
      compare && cutSummary(other ?? episode).duration ? ([selected, target] as const) : undefined;
    setPlayer({ cut, time, trigger, project, pair });
  };
  const stop = () => {
    focus.current = player?.trigger ?? "selected";
    setPlayer(null);
  };

  // A pending action owns one immutable edit. Never let a fallback selection
  // accept a delete/restore that belonged to a different document or cut.
  useLayoutEffect(() => {
    if (serial !== opened.current) {
      close();
      return;
    }
    if (action && action.episode !== episode) cancel();
    if (player && (player.project !== project || busy)) stop();
  }, [serial, project, busy]);
  // showModal focuses the first tab stop each time it enters the top layer.
  useLayoutEffect(() => {
    focus.current = "selected";
  }, []);
  useLayoutEffect(() => {
    const body = area.current;
    if (!body) return;
    body.inert = !!action;
    if (action || player || !focus.current) return;
    const requested = focus.current;
    focus.current = null;
    const el =
      requested !== "selected" && requested.isConnected
        ? requested
        : (body.querySelector<HTMLElement>('.cuts-list [aria-pressed="true"]') ??
          body.querySelector<HTMLInputElement>(".cuts-save input"));
    el?.focus();
  });
  function keydown(e: KeyboardEvent<HTMLDivElement>) {
    if (action || player || composing(e) || e.defaultPrevented) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === "KeyF") {
      e.preventDefault();
      const el = e.target as HTMLElement;
      const section =
        el.closest(".cuts-nav") || !area.current?.querySelector(".cuts-filters")
          ? ".cuts-nav"
          : ".cuts-filters";
      const where = area.current?.querySelector<HTMLElement>(section + " [data-cut-find]");
      if (where instanceof HTMLInputElement) {
        where.focus();
        where.select();
      } else if (where) where.click();
      else area.current?.querySelector<HTMLInputElement>(".cuts-save input")?.focus();
    }
  }
  const title = "整集剪辑方案";
  const saver = <SaveName cuts={cuts} save={save} disabled={busy} />;
  return (
    <>
      <Modal
        className={"cuts-sheet" + (!selected ? " is-empty" : "")}
        label={title}
        close={action ? cancel : close}
      >
        <div className="cuts-shell" ref={area} onKeyDown={keydown}>
          <header className="cuts-header">
            <h2>{title}</h2>
            <span title={episode.title}>{episode.title}</span>
            {selected && saver}
            <button className="vd-icon" aria-label="关闭剪辑方案" title="关闭剪辑方案" onClick={close}>
              <X aria-hidden size={16} />
            </button>
          </header>
          {selected ? (
            <>
              <div className="cuts-body">
                <CutList
                  cuts={found}
                  query={query}
                  setQuery={setQuery}
                  selected={selected}
                  choose={choose}
                  act={act}
                  preview={preview}
                  disabled={busy}
                />
                <section aria-label="方案对比" className="cuts-compare">
                  <Compare
                    selected={selected}
                    target={target}
                    cuts={cuts}
                    assets={assets}
                    current={current}
                    chooseTarget={setTarget}
                    episode={episode}
                    preview={preview}
                    jump={jump}
                  />
                </section>
              </div>
              <footer className="cuts-foot">
                <button
                  className="vd-button is-quiet"
                  disabled={busy || hidden}
                  onClick={(e) => act("rename", e.currentTarget)}
                >
                  <Pencil aria-hidden size={14} />
                  重命名
                </button>
                <button
                  className="vd-icon"
                  disabled={busy || hidden}
                  title="删除方案"
                  aria-label="删除方案"
                  onClick={(e) => act("delete", e.currentTarget)}
                >
                  <Trash2 aria-hidden size={15} />
                </button>
                <span>{hidden ? "先在查找结果中选择方案。" : "方案随工程保存，共享原片。"}</span>
                <button
                  className={"vd-button " + (unchanged ? "" : "is-primary")}
                  disabled={busy || hidden || unchanged}
                  onClick={(e) => act("restore", e.currentTarget)}
                >
                  {unchanged ? (
                    <>
                      <Check aria-hidden size={14} />
                      与当前一致
                    </>
                  ) : (
                    "恢复左侧方案"
                  )}
                </button>
              </footer>
            </>
          ) : (
            <div className="cuts-first">
              <Strip view={current} cut={null} assets={assets} preview={preview} />
              <h3>保留这版剪辑</h3>
              <p>为当前剪辑保存一份方案，以后可以对比选片、台词、配乐与批注，也能恢复整集。</p>
              <div>
                <span>本集方案 · 0</span>
                <span>{total(episode)}</span>
              </div>
              {saver}
            </div>
          )}
        </div>
        {action && (
          <CutAction pending={action} cuts={cuts} apply={apply} cancel={cancel} disabled={busy} />
        )}
      </Modal>
      {player && player.project === project && !busy && (
        <DeferredDialog
          load={loadPreview}
          close={stop}
          props={{
            project,
            episode,
            cut: player.cut,
            pair: player.pair,
            start: player.time,
            close: stop,
          }}
        />
      )}
    </>
  );
}
