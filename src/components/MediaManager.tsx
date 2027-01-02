import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  FolderOpen,
  LayoutGrid,
  List,
  Link2,
  LocateFixed,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { MediaCover, MediaMonitor, dimensions } from "./MediaMonitor";
import { MediaRelinkReview } from "./MediaRelinkReview";
import { Modal } from "./Modal";
import {
  libraryMatches,
  reuseSelection,
  type LibraryFilter,
  type LibrarySort,
} from "../lib/mediaLibrary";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import { MediaPanel, type MediaPanelProps } from "./MediaPanel";
import { kinds, mediaIndex, type Usage } from "../lib/mediaManager";
import { RESERVED_PROVIDER_NOTE } from "../lib/mediaProvider";
import { useMediaRelink } from "./useMediaRelink";
import "../styles/production.css";
import type { Project } from "../types/vedia";

const PAGE = 100;
const viewKey = "vedia.mediaView.v1";
function gridPreference(project: Project) {
  try {
    const preference = localStorage.getItem(viewKey);
    if (preference === "grid" || preference === "list") return preference === "grid";
  } catch {
    /* Choose from available posters. */
  }
  return project.assets.filter((asset) => asset.thumbnail_path && asset.kind !== "audio").length >= 4;
}

export function MediaManager(props: MediaPanelProps) {
  const project = useWorkbenchStore((s) => s.project);
  const [grid, setGrid] = useState(() => gridPreference(project));
  function changeView(asGrid: boolean) {
    setGrid(asGrid);
    try {
      localStorage.setItem(viewKey, asGrid ? "grid" : "list");
    } catch {
      /* This window remains usable without storage. */
    }
  }
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [sort, setSort] = useState<LibrarySort>("imported");
  const [removing, setRemoving] = useState<{ ids: string[]; project: Project }>();
  const selectedIds = useWorkbenchStore((s) => s.selectedShotIds);
  const search = useRef<HTMLInputElement>(null);
  const focusItem = useRef(false);
  const detail = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState("");
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const index = useMemo(() => mediaIndex(project), [project]);
  const {
    preview,
    setPreview,
    apply,
    backToList,
    refresh,
    stage,
    missing,
    desktop,
    busy,
    status,
    setError,
  } = useMediaRelink(project, index, props.close);
  const matches = useMemo(
    () => libraryMatches(project.assets, index, missing, query, filter, sort),
    [project, index, missing, query, filter, sort],
  );
  const currentPage = Math.max(0, Math.min(page, Math.ceil(matches.length / PAGE) - 1));
  const visible = matches.slice(currentPage * PAGE, (currentPage + 1) * PAGE);
  const asset = visible.find((a) => a.id === selected) ?? visible[0];
  const usage = asset ? (index.get(asset.id) ?? []) : [];
  const unused = useMemo(() => project.assets.filter((a) => !index.has(a.id)), [project, index]);
  const reuse = useMemo(
    () => (asset ? reuseSelection(project, selectedIds, asset) : undefined),
    [project, asset, selectedIds],
  );
  const totalPages = Math.ceil(matches.length / PAGE);

  useLayoutEffect(() => {
    if (focusItem.current) {
      const current = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      current?.focus({ preventScroll: true });
      current?.scrollIntoView({ block: "nearest" });
      focusItem.current = false;
    }
    detail.current?.scrollTo(0, 0);
  }, [asset, currentPage, preview]);
  useLayoutEffect(() => {
    list.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [grid]);
  function resetList() {
    setSelected("");
    setPage(0);
    list.current?.scrollTo(0, 0);
  }
  function locate(n: number) {
    const item = matches[n];
    if (!item) return;
    focusItem.current = true;
    setPage(Math.floor(n / PAGE));
    setSelected(item.id);
    if (item === asset) {
      list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      focusItem.current = false;
    }
  }
  function useHere(music = false) {
    const state = useWorkbenchStore.getState();
    if (
      !asset ||
      state.project !== project ||
      state.busyLabel ||
      busy ||
      !missing ||
      missing.has(asset.id) ||
      state.selectedShotIds !== selectedIds
    )
      return;
    if (music) {
      if (asset.kind !== "audio") return;
      state.addBgmAssets([asset]);
      state.showToast("success", "已加入本集配乐 · 可撤销");
    } else {
      const n = state.reuseAsset(asset.id);
      if (!n) return;
      state.showToast(
        "success",
        "已加入 " +
          n +
          " 镜" +
          (reuse?.already ? "，跳过 " + reuse.already + " 镜重复项" : "") +
          " · 可撤销",
      );
    }
    props.close();
  }
  function remove() {
    if (!removing) return;
    setRemoving(undefined);
    const state = useWorkbenchStore.getState();
    if (state.project !== removing.project) return setError("工程已变化，请重新核对未引用的素材。");
    const n = state.forgetUnused(removing.ids);
    if (!n) return setError("未移除任何素材，请重新检查引用。");
    state.showToast("success", "已从工程移除 " + n + " 项，原件已保留 · 可撤销");
    props.close();
  }
  const jump = (use: Usage) => {
    if (use.cut) return;
    const s = useWorkbenchStore.getState();
    s.setIsPlaying(false);
    s.selectEpisode(use.episode);
    if (use.shot) s.selectShot(use.shot);
    else if (use.onset != null) {
      const time = use.onset;
      const shots = assembleEpisode(useWorkbenchStore.getState().project);
      const end = shots.reduce((sum, item) => sum + item.duration_us, 0);
      const shot =
        shots.find((item) => item.timeline_start_us + item.duration_us > time) ??
        shots[shots.length - 1];
      if (shot) s.selectShot(shot.shot_id, false);
      s.setPlayheadUs(Math.min(time, end));
    }
    props.close();
  };
  const offline = !!asset && !!missing?.has(asset.id);
  const canUse = !!asset && !!missing && !offline && !busy;
  const targetCount = reuse ? reuse.jobs.length + reuse.already : 0;
  const removeIds = filter === "unused" ? matches : unused;
  return (
    <MediaPanel
      {...props}
      title="素材管理"
      summary={
        <>
          {project.assets.length} 项素材
          {missing &&
            (missing.size ? (
              <span className="media-warning"> · {missing.size} 离线</span>
            ) : (
              !!project.assets.length && " · 全部在线"
            ))}
        </>
      }
    >
      {status}
      {preview ? (
        <MediaRelinkReview
          rows={preview}
          update={setPreview}
          busy={!!busy}
          desktop={desktop}
          apply={apply}
          close={backToList}
        />
      ) : (
        <div
          className="media-library"
          onKeyDown={(event) => {
            if (!event.currentTarget.contains(event.target as Node)) return;
            if (
              (event.metaKey || event.ctrlKey) &&
              event.key.toLowerCase() === "f" &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.stopPropagation();
              search.current?.select();
            }
          }}
        >
          <p className="media-source-note">{RESERVED_PROVIDER_NOTE}</p>
          <div className="media-tools">
            <div className="media-search">
              <Search size={14} />
              <input
                type="search"
                aria-label="搜索素材"
                ref={search}
                value={query}
                placeholder="文件名、路径、镜头或方案"
                onChange={(e) => {
                  resetList();
                  setQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    e.stopPropagation();
                    resetList();
                    setQuery("");
                  }
                  if ((e.key === "ArrowDown" || e.key === "Enter") && matches.length) {
                    e.preventDefault();
                    locate(0);
                  }
                }}
              />
              {query && (
                <button
                  className="vd-icon"
                  aria-label="清空素材搜索"
                  onClick={() => {
                    resetList();
                    setQuery("");
                    search.current?.focus();
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
            <select
              className="media-field"
              aria-label="筛选素材"
              value={filter}
              onChange={(e) => {
                resetList();
                setFilter(e.target.value as LibraryFilter);
              }}
            >
              <option value="all">全部素材 · {project.assets.length}</option>
              <option value="offline" disabled={!missing}>
                离线 · {missing?.size ?? "未检查"}
              </option>
              <option value="live">当前选用</option>
              <option value="unused">未引用 · {unused.length}</option>
              {Object.entries(kinds).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
            <label className="media-sort" title="素材排序">
              <ArrowUpDown size={14} />
              <select
                aria-label="素材排序"
                value={sort}
                onChange={(e) => {
                  resetList();
                  setSort(e.target.value as LibrarySort);
                }}
              >
                <option value="imported">导入顺序</option>
                <option value="name">文件名</option>
                <option value="duration">时长优先</option>
                <option value="usage">引用最多</option>
              </select>
            </label>
            <button
              className="vd-button media-refresh"
              aria-label="检查离线"
              title="检查离线"
              disabled={!!busy}
              onClick={refresh}
            >
              <RefreshCw size={14} />
              <span>检查离线</span>
            </button>
            <button
              className={"vd-button" + (missing?.size ? " is-primary" : "")}
              onClick={() => stage()}
              disabled={!!busy || !missing?.size}
            >
              <Link2 size={15} />
              批量重连
            </button>
          </div>
          {asset ? (
            <div className="media-split">
              <div className="media-items">
                <div
                  role="listbox"
                  aria-label="素材列表"
                  ref={list}
                  className={"media-list" + (grid ? " is-grid" : "")}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === " " || e.key === "Enter") {
                      e.preventDefault();
                      if (!e.repeat)
                        detail.current
                          ?.querySelector<HTMLButtonElement>(".media-start, .media-player button")
                          ?.click();
                      return;
                    }
                    const index = matches.indexOf(asset);
                    const columns = grid
                      ? Number(getComputedStyle(e.currentTarget).getPropertyValue("--media-columns")) ||
                        1
                      : 1;
                    const n: Record<string, number> = {
                      ArrowDown: index + columns,
                      ArrowUp: index - columns,
                      ArrowRight: index + 1,
                      ArrowLeft: index - 1,
                      Home: 0,
                      End: matches.length - 1,
                      PageDown: index + PAGE,
                      PageUp: index - PAGE,
                    };
                    if (typeof n[e.key] !== "number") return;
                    e.preventDefault();
                    locate(Math.max(0, Math.min(n[e.key], matches.length - 1)));
                  }}
                >
                  {visible.map((item, i) => {
                    const missingItem = missing?.has(item.id);
                    const references = index.get(item.id)?.length ?? 0;
                    return (
                      <button
                        role="option"
                        key={item.id}
                        aria-selected={item === asset}
                        tabIndex={item === asset ? 0 : -1}
                        aria-setsize={matches.length}
                        aria-posinset={currentPage * PAGE + i + 1}
                        onClick={() => setSelected(item.id)}
                        onDoubleClick={() =>
                          detail.current?.querySelector<HTMLButtonElement>(".media-start")?.click()
                        }
                        title={item.file_name + " · " + dimensions(item)}
                        aria-keyshortcuts="Enter Space"
                      >
                        <MediaCover asset={item} offline={!!missingItem} />
                        <span className="media-name">
                          <strong title={item.file_name}>{item.file_name}</strong>
                          <span>{dimensions(item)}</span>
                        </span>
                        <span className={missingItem ? "media-warning" : ""}>
                          {missingItem ? "离线" : references ? references + " 处" : "未引用"}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {totalPages > 1 && (
                  <div className="media-pagination">
                    <button
                      className="vd-icon"
                      aria-label="上一页"
                      disabled={!currentPage}
                      onClick={() => locate((currentPage - 1) * PAGE)}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    {currentPage + 1} / {totalPages}
                    <button
                      className="vd-icon"
                      aria-label="下一页"
                      disabled={currentPage + 1 >= totalPages}
                      onClick={() => locate((currentPage + 1) * PAGE)}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                )}
              </div>
              <div className="media-detail" ref={detail}>
                <MediaMonitor key={asset.id} asset={asset} offline={offline} />
                <div className="media-meta">
                  <div>
                    <h3 data-selectable>{asset.file_name}</h3>
                    <button className="vd-button" disabled={!!busy} onClick={() => stage(asset)}>
                      重新指定
                    </button>
                  </div>
                  <p>
                    {dimensions(asset)} · {missing ? (offline ? "离线" : "在线") : "尚未检查"}
                  </p>
                  {desktop ? (
                    <p data-selectable className="media-path">
                      {asset.source_path}
                    </p>
                  ) : (
                    offline && (
                      <p className="media-warning">原有剪点已保留，重新指定本地文件即可恢复。</p>
                    )
                  )}
                </div>
                {canUse && reuse && (targetCount > 0 || asset.kind === "audio") && (
                  <div className="media-reuse">
                    {!!targetCount && (
                      <div>
                        <strong>
                          {targetCount === 1 ? reuse.title : "已选 " + targetCount + " 镜"}
                        </strong>
                        <span>
                          {!reuse.jobs.length
                            ? "已在候选中"
                            : reuse.filled === reuse.jobs.length
                              ? "空版本池将直接选用"
                              : "已有选片保持不变"}
                          {!!reuse.jobs.length && !!reuse.already && " · 跳过 " + reuse.already + " 镜"}
                        </span>
                      </div>
                    )}
                    <div className="media-actions">
                      {asset.kind === "audio" && (
                        <button className="vd-button" onClick={() => useHere(true)}>
                          加入配乐
                        </button>
                      )}
                      {!!reuse.jobs.length && (
                        <button className="vd-button is-primary" onClick={() => useHere()}>
                          <CornerDownRight size={14} />
                          {reuse.slot === "voice" ? "加入配音" : "加入画面"}
                          {targetCount > 1 ? " · " + reuse.jobs.length + " 镜" : ""}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <div className="media-usage">
                  <h4>引用位置 · {usage.length}</h4>
                  {!usage.length && <p>所有分集和方案均未引用。</p>}
                  {usage.map((use, i) => (
                    <div key={i}>
                      <div>
                        <span>{use.label}</span>
                        <p>
                          {use.detail} · {use.active ? "选用" : use.shot ? "候选" : "已静音"}
                        </p>
                      </div>
                      {use.cut ? (
                        <span>方案只读</span>
                      ) : (
                        <button className="vd-button is-quiet" onClick={() => jump(use)}>
                          <LocateFixed size={13} />
                          {use.shot ? "定位镜头" : "定位配乐"}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="media-blank">
              <FolderOpen size={30} strokeWidth={1.4} />
              {project.assets.length ? (
                <>
                  <h3>没有匹配的素材</h3>
                  <button
                    className="vd-button"
                    onClick={() => {
                      resetList();
                      setQuery("");
                      setFilter("all");
                    }}
                  >
                    显示全部素材
                  </button>
                </>
              ) : (
                <>
                  <h3>还没有素材</h3>
                  <p>导入画面、配音或配乐后，可以在这里预览和复用原片。</p>
                </>
              )}
            </div>
          )}
          <footer className="media-footer">
            <div className="media-modes" role="group" aria-label="素材视图">
              <button
                className="vd-icon"
                title="列表视图"
                aria-label="列表视图"
                aria-pressed={!grid}
                onClick={() => changeView(false)}
              >
                <List size={15} />
              </button>
              <button
                className="vd-icon"
                title="网格视图"
                aria-label="网格视图"
                aria-pressed={grid}
                onClick={() => changeView(true)}
              >
                <LayoutGrid size={14} />
              </button>
            </div>
            <span>
              {filter !== "all" || query ? (
                matches.length + " 项匹配"
              ) : missing?.size ? (
                "同名匹配包含扩展名和大小写。"
              ) : project.assets.length > 0 ? (
                <span className="media-key-help">方向键选择 · 空格预览</span>
              ) : null}
            </span>
            {unused.length > 0 &&
              (filter === "unused" ? (
                <button
                  className="vd-button is-quiet"
                  disabled={!!busy || !removeIds.length}
                  onClick={() => setRemoving({ ids: removeIds.map((item) => item.id), project })}
                >
                  <Trash2 size={14} />
                  移除未引用 · {removeIds.length}
                </button>
              ) : (
                <button
                  className="vd-button is-quiet"
                  disabled={!!busy}
                  onClick={() => {
                    resetList();
                    setQuery("");
                    setFilter("unused");
                  }}
                >
                  查看未引用 · {unused.length}
                  <ChevronRight size={13} />
                </button>
              ))}
          </footer>
          {removing && (
            <Modal label="移除未引用素材" className="vd-confirm" close={() => setRemoving(undefined)}>
              <div className="vd-confirm-heading">
                <Trash2 size={17} />
                <h2>从工程中移除 {removing.ids.length} 项未引用素材？</h2>
              </div>
              <p>
                仅移除当前筛选出的工程记录。磁盘原件会保留，所有分集和方案引用的素材都不会移除。可一次撤销。
              </p>
              <div className="vd-modal-actions">
                <button className="vd-button" onClick={() => setRemoving(undefined)}>
                  取消
                </button>
                <button className="vd-button is-danger" onClick={remove}>
                  确认移除
                </button>
              </div>
            </Modal>
          )}
        </div>
      )}
    </MediaPanel>
  );
}
