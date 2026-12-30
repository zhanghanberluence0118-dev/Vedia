import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  AudioLines,
  Check,
  CircleX,
  CircleCheck,
  Columns2,
  Headphones,
  MessageSquareText,
  MoreHorizontal,
  ScanLine,
  Star,
  Trash2,
  Video,
} from "lucide-react";
import { toPlayableUrl } from "../lib/api";
import { getPreviewUrl } from "../lib/preview";
import { formatSec } from "../lib/time";
import type { Asset, Take } from "../types/vedia";
import {
  LibraryMenu,
  LibraryThumbnail,
  menuBelow,
  usePanelSize,
  type MenuPosition,
} from "./LibraryControls";
import { SourceSkim } from "./SourceSkim";

export type TakeAction = "choose" | "source" | "compare" | "note" | "starred" | "rejected" | "remove";
export type TakeSlot = "picture" | "voice";
type Action = (action: TakeAction, take: Take) => void;

type Props = {
  slot: TakeSlot;
  takes: Take[];
  assets: ReadonlyMap<string, Asset>;
  active: Take | undefined;
  list: boolean;
  selecting: boolean;
  onAction: Action;
  locate: number;
  clearFilter: () => void;
};

function Candidate({
  take,
  asset,
  index,
  selected,
  canCompare,
  voice,
  tabStop,
  onAction,
  menu,
  onFocus,
}: {
  take: Take;
  asset?: Asset;
  index: number;
  selected: boolean;
  canCompare: boolean;
  voice: boolean;
  tabStop: boolean;
  onAction: Action;
  menu: (at: MenuPosition) => void;
  onFocus: () => void;
}) {
  const file = asset?.file_name || "找不到素材";
  const skim = asset?.kind === "video" && getPreviewUrl(asset);
  const starred = take.rating === "starred",
    rejected = take.rating === "rejected";
  const tabIndex = tabStop ? 0 : -1;
  const button = useRef<HTMLButtonElement>(null);
  const canOpen = !!asset;
  const openSource = `打开 ${take.label} 源监视器`;
  const compare = `与当前版本对照 ${take.label}`;
  const position = useRef({ x: 0, y: 0 });

  return (
    <div
      data-take-id={take.id}
      data-index={index}
      data-active={selected || undefined}
      data-rejected={rejected || undefined}
      className="take-item"
      onContextMenu={(e) => {
        e.preventDefault();
        if (button.current) menu({ x: e.clientX, y: e.clientY, trigger: button.current });
      }}
    >
      <button
        ref={button}
        className="take-choice"
        tabIndex={tabIndex}
        aria-pressed={selected}
        aria-label={`${selected ? "当前" : "选用"} ${take.label} · ${file}`}
        aria-keyshortcuts="Enter Space Shift+F10"
        title={`${take.label} · ${file}\n单击选用，空格打开源监视器`}
        onFocus={onFocus}
        onPointerDown={(e) => {
          position.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          if (
            e.detail &&
            Math.hypot(e.clientX - position.current.x, e.clientY - position.current.y) >= 4
          )
            return;
          if (canOpen) onAction("choose", take);
        }}
      >
        <span
          className="take-frame"
          data-portrait={(!!asset?.height && !!asset.width && asset.height > asset.width) || undefined}
        >
          <LibraryThumbnail
            url={toPlayableUrl(asset?.thumbnail_path)}
            fallback={voice ? <AudioLines size={22} /> : <Video size={22} />}
          />
          {skim && <SourceSkim url={skim} start={take.trim_in_us} end={take.trim_out_us} />}
          <span className="take-duration">{formatSec(take.trim_out_us - take.trim_in_us)}</span>
        </span>
      </button>
      <div className="take-tools">
        <button
          tabIndex={tabIndex}
          className="take-star"
          title={starred ? "取消星标" : "星标候选"}
          aria-pressed={starred}
          onClick={() => onAction("starred", take)}
        >
          <Star size={15} fill={starred ? "currentColor" : "none"} />
        </button>
        {canOpen && (
          <button
            tabIndex={tabIndex}
            aria-label={openSource}
            title={openSource}
            onClick={() => onAction("source", take)}
          >
            {voice ? <Headphones size={15} /> : <ScanLine size={15} />}
            <span>源片</span>
          </button>
        )}
        {canOpen && canCompare && (
          <button
            tabIndex={tabIndex}
            aria-label={compare}
            title={compare}
            onClick={() => onAction("compare", take)}
          >
            <Columns2 size={15} />
            <span>对照</span>
          </button>
        )}
      </div>
      <div className="take-caption">
        <span className="take-label">
          {rejected && <CircleX size={13} aria-label="已淘汰" />}
          <span className="truncate">{take.label}</span>
        </span>
        <button
          title="版本操作"
          aria-label={`${take.label} 更多操作`}
          aria-haspopup="menu"
          tabIndex={tabIndex}
          className="lib-action take-more"
          onClick={(e) => menu(menuBelow(e.currentTarget))}
        >
          {selected && <CircleCheck className="take-current" size={15} />}
          <MoreHorizontal size={16} />
        </button>
        <button
          className="take-note"
          tabIndex={tabIndex}
          aria-label={`编辑 ${take.label} 备注`}
          title={take.note ? file + "\n" + take.note : file + " · 添加选片备注"}
          onClick={() => onAction("note", take)}
        >
          <MessageSquareText size={13} data-noted={!!take.note || undefined} />
          <span className="truncate">{take.note || file}</span>
          <span className="take-length">{formatSec(take.trim_out_us - take.trim_in_us)}</span>
        </button>
      </div>
    </div>
  );
}

const PAD = 8;

export function TakeShelf({
  slot,
  takes: matched,
  assets,
  active,
  list,
  selecting,
  onAction,
  locate,
  clearFilter,
}: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const { width, height } = usePanelSize(viewport);
  const [menu, setMenu] = useState<(MenuPosition & { id: string }) | null>(null);
  const [scrollRow, setScrollRow] = useState(0);
  const [cursor, setCursor] = useState(active?.id);
  const pendingFocus = useRef<number | null>(null);
  const voice = slot === "voice";
  // Shortlists get a full-width hero in selection mode. Long candidate
  // lists retain uniform virtual rows and the original take order.
  const feature =
    selecting &&
    !voice &&
    !list &&
    matched.length > 1 &&
    matched.length <= 8 &&
    !!active &&
    matched.includes(active);
  const takes = useMemo(
    () => (feature && active ? [active, ...matched.filter((t) => t !== active)] : matched),
    [matched, feature, active],
  );
  const firstAsset = takes.length > 0 && assets.get(takes[0].asset_id);
  const portrait = firstAsset && (firstAsset.height || 0) > (firstAsset.width || 0);
  // When the entire shortlist fits, compare images at equal size. Retain
  // the current take first without making the alternatives harder to read.
  const ratio = portrait ? 1.3 : 9 / 16;
  const previewHeight = (w: number) =>
    Math.round(Math.max(62, Math.min(height - 56, w * ratio, portrait ? 236 : 226)));
  const required = PAD * 2 + takes.length * (previewHeight(width - 32) + 32) + (takes.length - 1) * 13;
  const compact = feature && (takes.length > 3 || height < required);
  const rows = voice || list || compact;
  const cols =
    rows || feature || takes.length < 2 || (!portrait && takes.length <= 3 && width < 375)
      ? 1
      : width >= 448 && takes.length >= 3
        ? 3
        : 2;
  const gap = rows ? 6 : cols === 1 ? 13 : 9;
  const cell = (width - 32 - (cols - 1) * gap) / cols;
  const preview = previewHeight(cell);
  const mediaHeight = rows ? 54 : preview;
  const cardHeight = rows ? 68 : mediaHeight + 32;
  const pitch = cardHeight + gap;
  const extra = compact ? preview + 32 - cardHeight : 0;
  const count = Math.ceil(takes.length / cols);
  const total = count * pitch - gap + extra;
  const activeIndex = useMemo(() => takes.findIndex((t) => t.id === active?.id), [takes, active?.id]);

  // Compute geometry from this pane (not the window). Keep only a few
  // neighboring rows alive, even when an import adds thousands of takes.
  const firstRow = count <= 12 ? 0 : Math.max(0, scrollRow - 2);
  const start = firstRow * cols;
  const end =
    count <= 12
      ? takes.length
      : Math.min(takes.length, (scrollRow + Math.ceil(height / pitch) + 3) * cols);
  const visible = takes.slice(start, end);
  const tabStop =
    visible.find((t) => t.id === cursor) ?? visible.find((t) => t.id === active?.id) ?? visible[0];
  const context = menu && visible.find((t) => t.id === menu.id);
  const canCompare = (t: Take) =>
    !voice && !!active && active.id !== t.id && assets.has(active.asset_id);

  function reveal(index: number) {
    const node = viewport.current;
    if (!node || !node.clientHeight) return;
    const y = PAD + Math.floor(Math.max(index, 0) / cols) * pitch + (index > 0 ? extra : 0);
    const size = cardHeight + (index <= 0 ? extra : 0);
    if (y - PAD < node.scrollTop || node.clientHeight < size + PAD * 2) node.scrollTop = y - PAD;
    else if (y + size + PAD > node.scrollTop + node.clientHeight)
      node.scrollTop = y + size + PAD - node.clientHeight;
    setScrollRow(Math.floor(node.scrollTop / pitch));
  }
  useLayoutEffect(() => {
    setCursor(active?.id);
    reveal(activeIndex);
  }, [active?.id, activeIndex, locate, cols, pitch, height, extra]);

  function focus(index: number) {
    const node = viewport.current?.querySelector<HTMLButtonElement>(
      `[data-index="${index}"] .take-choice`,
    );
    if (!node) return false;
    node.focus({ preventScroll: true });
    return true;
  }
  useLayoutEffect(() => {
    if (pendingFocus.current !== null && focus(pendingFocus.current)) pendingFocus.current = null;
  });
  function keyboard(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    const element = e.target as HTMLElement;
    const index = Number(element.closest<HTMLElement>("[data-index]")?.dataset.index);
    const take = takes[index];
    if (!take) return;
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      setMenu({ ...menuBelow(element), id: take.id });
      return;
    }
    if (!e.shiftKey && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      if (!e.repeat) onAction("remove", take);
      return;
    }
    if (!element.classList.contains("take-choice")) return;
    if (e.key === "Enter" || e.code === "Space") {
      e.preventDefault();
      if (e.repeat) return;
      if (e.shiftKey && e.key === "Enter" && canCompare(take)) onAction("compare", take);
      else if (!e.shiftKey) onAction(e.key === "Enter" ? "choose" : "source", take);
      return;
    }
    const page = Math.max(1, Math.floor(height / pitch)) * cols;
    const targets: Record<string, number> = {
      ArrowLeft: index - 1,
      ArrowRight: index + 1,
      ArrowUp: index - cols,
      ArrowDown: index + cols,
      Home: 0,
      End: takes.length - 1,
      PageUp: index - page,
      PageDown: index + page,
    };
    if (!Object.prototype.hasOwnProperty.call(targets, e.key)) return;
    e.preventDefault();
    const next = Math.min(takes.length - 1, Math.max(0, targets[e.key]));
    setCursor(takes[next].id);
    reveal(next);
    if (!focus(next)) pendingFocus.current = next;
  }

  return (
    <div
      ref={viewport}
      className="take-shelf"
      data-layout={rows ? "list" : "grid"}
      data-voice={voice || undefined}
      data-feature={feature || undefined}
      data-cols={cols}
      role="region"
      aria-label={voice ? "配音版本" : "画面版本"}
      onKeyDown={keyboard}
      onScroll={(e) => {
        if (count > 12) setScrollRow(Math.floor(e.currentTarget.scrollTop / pitch));
      }}
    >
      {!takes.length ? (
        <div className="lib-empty">
          <p>没有匹配的版本</p>
          <button className="vd-button" onClick={clearFilter}>
            清除筛选
          </button>
        </div>
      ) : (
        <div style={{ height: total, position: "relative" }}>
          <div
            className="take-window"
            style={
              {
                top: firstRow * pitch,
                gridTemplateColumns: `repeat(${cols},minmax(0,1fr))`,
                gridAutoRows: cardHeight,
                gridTemplateRows: feature ? cardHeight + extra + "px" : undefined,
                "--take-hero-height": preview + "px",
                gap,
                "--take-media-height": mediaHeight + "px",
              } as CSSProperties
            }
          >
            {visible.map((take, i) => (
              <Candidate
                key={take.id}
                take={take}
                asset={assets.get(take.asset_id)}
                voice={voice}
                index={start + i}
                selected={take.id === active?.id}
                canCompare={canCompare(take)}
                tabStop={take === tabStop}
                onAction={onAction}
                menu={(at) => setMenu({ ...at, id: take.id })}
                onFocus={() => setCursor(take.id)}
              />
            ))}
          </div>
        </div>
      )}
      {menu && context && (
        <LibraryMenu
          label="版本操作"
          at={menu}
          close={() => setMenu(null)}
          actions={[
            {
              label: "选用此版本",
              icon: Check,
              disabled: active?.id === context.id || !assets.has(context.asset_id),
              run: () => onAction("choose", context),
              hint: "↩︎",
            },
            {
              label: "打开源监视器",
              icon: ScanLine,
              disabled: !assets.has(context.asset_id),
              run: () => onAction("source", context),
              hint: "空格",
            },
            ...(canCompare(context)
              ? [
                  {
                    label: "与当前版本对照",
                    icon: Columns2,
                    disabled: !assets.has(context.asset_id),
                    run: () => onAction("compare", context),
                    hint: "⇧↩︎",
                  },
                ]
              : []),
            {
              label: context.note ? "编辑选片备注" : "添加选片备注",
              icon: MessageSquareText,
              separator: true,
              run: () => onAction("note", context),
            },
            {
              label: context.rating === "starred" ? "取消星标" : "星标候选",
              icon: Star,
              run: () => onAction("starred", context),
            },
            {
              label: context.rating === "rejected" ? "取消淘汰" : "标记淘汰",
              icon: CircleX,
              run: () => onAction("rejected", context),
            },
            {
              label: "移除此版本",
              icon: Trash2,
              separator: true,
              danger: true,
              run: () => onAction("remove", context),
              hint: "⌫",
            },
          ]}
        />
      )}
    </div>
  );
}
