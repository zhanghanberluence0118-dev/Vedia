import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  AudioLines,
  ChevronDown,
  FileText,
  LayoutGrid,
  List,
  ListFilter,
  Plus,
  Search,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { errorMessage, pickAndProbeMedia } from "../lib/api";
import { useWorkbenchCommand } from "../lib/commands";
import { assembleEpisode, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Asset, Project, Shot, Take } from "../types/vedia";
import { usePanelSize } from "./LibraryControls";
import { hasBlockingModal, Modal } from "./Modal";
import { SourceMonitor } from "./SourceMonitor";
import { TakeComparison } from "./TakeComparison";
import { TakeControls } from "./TakeControls";
import { TakeNote } from "./TakeNote";
import { TakeShelf, type TakeAction, type TakeSlot } from "./TakeShelf";
import "./versionPool.css";

const tabs = ["picture", "voice", "script"] as const;
type Tab = (typeof tabs)[number];
type Session = {
  kind: "source" | "compare" | "note" | "remove";
  project: Project;
  shot: Shot;
  slot: TakeSlot;
  take: Take;
  asset?: Asset;
  current?: Take;
  offset: number;
};

function TakeDialog({ session, close }: { session: Session; close: () => void }) {
  const { kind, project, shot, slot, take, asset, current, offset } = session;
  const stale = useWorkbenchStore((s) => s.project !== project || s.selectedShotId !== shot.id);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const selected = take.id === current?.id;
  const takes = slot === "picture" ? shot.picture_takes : shot.voice_takes;
  function commit(change: () => void) {
    const state = useWorkbenchStore.getState();
    if (state.busyLabel || state.project !== project || state.selectedShotId !== shot.id) return;
    change();
    close();
  }
  if (kind === "source" && asset)
    return (
      <SourceMonitor
        session={{ slot, project, shotId: shot.id, asset, take, active: selected }}
        close={close}
      />
    );
  if (kind === "note")
    return (
      <TakeNote
        take={take}
        file={asset?.file_name ?? ""}
        close={close}
        stale={stale}
        busy={busy}
        takes={takes}
        save={(note, label) =>
          commit(() => {
            const state = useWorkbenchStore.getState();
            state.updateTake(shot.id, slot, take.id, {
              ...(note === take.note ? {} : { note }),
              ...(label === take.label ? {} : { label }),
            });
            state.finishEditing();
          })
        }
      />
    );
  if (kind === "remove") {
    const next = takes.find((other) => other.id !== take.id);
    const slotName = slot === "picture" ? "画面" : "配音";
    return (
      <Modal label="移除版本" close={close} className="vd-confirm">
        <div className="vd-confirm-heading">
          <Trash2 size={18} />
          <h2>移除「{take.label}」？</h2>
        </div>
        <p>
          将从「{shot.title}」移除此{slotName}版本{take.note ? "及备注" : ""}，保留原始素材。
          {selected && (next ? `将改用「${next.label}」。` : `移除后此镜将没有${slotName}。`)}
        </p>
        {stale && <p role="alert">工程或镜头已变化，请重新选择版本。</p>}
        <div className="vd-modal-actions">
          <button className="vd-button" onClick={close}>
            取消
          </button>
          <button
            className="vd-button is-danger"
            disabled={busy || stale}
            onClick={() =>
              commit(() => {
                useWorkbenchStore.getState().deleteTake(shot.id, slot, take.id);
              })
            }
          >
            确认移除
          </button>
        </div>
      </Modal>
    );
  }
  if (kind !== "compare" || !current || !asset) return null;
  const byId = new Map(project.assets.map((a) => [a.id, a]));
  const currentAsset = byId.get(current.asset_id);
  if (!currentAsset) return null;
  const choices = takes.flatMap((t) => {
    const file = byId.get(t.asset_id);
    return file && t.id !== current.id ? [{ take: t, asset: file }] : [];
  });
  return (
    <TakeComparison
      current={{ take: current, asset: currentAsset }}
      candidate={{ take, asset }}
      fps={project.settings.fps}
      initialOffset={offset}
      choices={choices}
      busy={busy}
      stale={stale}
      close={close}
      choose={(id) => commit(() => useWorkbenchStore.getState().activateTake(shot.id, "picture", id))}
    />
  );
}

function ShotText({ shot }: { shot: Shot }) {
  const { updateShotText } = useWorkbenchStore.getState();
  return (
    <div className="take-script">
      <label>
        镜头标题
        <input
          type="text"
          data-shot-title
          value={shot.title}
          onChange={(e) => updateShotText(shot.id, { title: e.target.value })}
        />
      </label>
      <label>
        画面描述
        <textarea
          rows={4}
          placeholder="景别、动作或画面提示词"
          value={shot.picture_description}
          onChange={(e) => updateShotText(shot.id, { picture_description: e.target.value })}
        />
      </label>
      <div>
        <div className="take-script-caption">
          <label htmlFor="take-dialogue">台词与旁白</label>
          <label>
            <input
              type="checkbox"
              checked={shot.subtitle_enabled}
              onChange={(e) => updateShotText(shot.id, { subtitle_enabled: e.target.checked })}
            />
            显示字幕
          </label>
        </div>
        <textarea
          id="take-dialogue"
          rows={5}
          placeholder="输入本镜台词"
          value={shot.dialogue_text}
          onChange={(e) => updateShotText(shot.id, { dialogue_text: e.target.value })}
        />
      </div>
    </div>
  );
}

const normalize = (v: string) => v.trim().normalize("NFKC").toLocaleLowerCase();
const noTakes: Take[] = [];

export function VersionPool() {
  const project = useWorkbenchStore((s) => s.project);
  const id = useWorkbenchStore((s) => s.selectedShotId);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const { setBusy, showToast, attachAssetsToShot, updateTake, activateTake } =
    useWorkbenchStore.getState();
  const episode =
    project.episodes.find((ep) => ep.id === project.active_episode_id) ?? project.episodes[0];
  const shot = useMemo(() => {
    for (const scene of episode?.scenes ?? []) {
      const found = scene.shots.find((s) => s.id === id);
      if (found) return found;
    }
  }, [episode?.scenes, id]);
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);
  const [tab, setTab] = useState<Tab>("picture");
  const [session, setSession] = useState<Session | null>(null);
  const [list, setList] = useState(false);
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [locate, setLocate] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const { height } = usePanelSize(panel);
  const slot = tab === "voice" ? "voice" : "picture";
  const takes = (slot === "picture" ? shot?.picture_takes : shot?.voice_takes) ?? noTakes;
  const activeId = slot === "picture" ? shot?.active_picture_id : shot?.active_voice_id;
  const active = takes.find((t) => t.id === activeId);
  const asset = active && assets.get(active.asset_id);
  const opened = expanded ?? height >= 476;
  const keyword = normalize(query);
  const matches = useMemo(() => {
    if (!keyword && filter === "all") return takes;
    return takes.filter((t) => {
      if (
        filter === "noted"
          ? !t.note
          : filter === "kept"
            ? t.rating === "rejected"
            : filter !== "all" && filter !== t.rating
      )
        return false;
      return (
        !keyword ||
        [t.label, t.note, assets.get(t.asset_id)?.file_name ?? ""].some((s) =>
          normalize(s).includes(keyword),
        )
      );
    });
  }, [keyword, takes, filter, assets]);

  function clearFilter() {
    setSearching(false);
    setQuery("");
    setFilter("all");
  }
  useLayoutEffect(clearFilter, [project.id, shot?.id, tab]);
  const previous = useRef(activeId);
  useLayoutEffect(() => {
    // A numeric shortcut can activate an item outside the current filter.
    if (previous.current !== activeId && active && !matches.includes(active)) clearFilter();
    previous.current = activeId;
  }, [activeId, active, matches]);

  async function add(target: Shot, slot: TakeSlot) {
    if (useWorkbenchStore.getState().busyLabel) return;
    const name = slot === "voice" ? "配音" : "画面";
    try {
      setBusy(`正在读取${name}素材…`);
      const incoming = await pickAndProbeMedia(slot === "picture" ? "video" : "audio");
      if (!incoming.length) return;
      const state = useWorkbenchStore.getState();
      if (state.project !== project || state.selectedShotId !== target.id) {
        showToast("info", "工程或镜头已切换，未添加素材。");
        return;
      }
      attachAssetsToShot(target.id, slot, incoming);
      clearFilter();
      showToast("success", `已添加 ${incoming.length} 个${name}版本，可撤销`);
    } catch (error) {
      showToast("error", errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  function act(action: TakeAction, take: Take, kind: TakeSlot = slot) {
    const state = useWorkbenchStore.getState();
    if (
      !shot ||
      state.busyLabel ||
      hasBlockingModal() ||
      state.project !== project ||
      state.selectedShotId !== shot.id
    )
      return;
    if (action === "starred" || action === "rejected") {
      updateTake(shot.id, kind, take.id, { rating: take.rating === action ? "normal" : action });
      return;
    }
    const asset = assets.get(take.asset_id);
    if (!asset && action !== "note" && action !== "remove") {
      showToast("info", "找不到素材，请在素材管理中重新连接。");
      return;
    }
    if (action === "choose") {
      activateTake(shot.id, kind, take.id);
      return;
    }
    const current =
      kind === "picture" ? shot.picture_takes.find((t) => t.id === shot.active_picture_id) : active;
    let offset = 0;
    if (action === "compare") {
      if (!current || !assets.has(current.asset_id)) {
        showToast("info", "请先在素材管理中重新连接当前画面。");
        return;
      }
      const source = assembleEpisode(project).find((s) => s.shot_id === shot.id);
      if (
        source &&
        state.playheadUs >= source.timeline_start_us &&
        state.playheadUs < source.timeline_start_us + source.duration_us
      )
        offset = state.playheadUs - source.timeline_start_us;
    }
    state.setIsPlaying(false);
    setSession({ kind: action, shot, project, take, current, asset, slot: kind, offset });
  }

  function inspect(kind: "source" | "note") {
    if (active) act(kind, active);
    else showToast("info", slot === "voice" ? "本镜还未选用配音。" : "本镜还未选用画面。");
  }
  function compare() {
    const candidates = shot?.picture_takes.filter(
      (t) => t.id !== shot.active_picture_id && assets.has(t.asset_id),
    );
    const candidate = candidates?.find((t) => t.rating !== "rejected") ?? candidates?.[0];
    if (!candidate || !shot?.active_picture_id) {
      showToast("info", "请先选用画面，并添加另一个版本。");
      return;
    }
    setTab("picture");
    act("compare", candidate, "picture");
  }
  function reveal(tab: Tab) {
    setTab(tab);
    requestAnimationFrame(() => {
      const root = panel.current;
      if (!root || hasBlockingModal()) return;
      const target =
        root.querySelector<HTMLElement>("[data-shot-title],[data-take-import]") ??
        root.querySelector<HTMLElement>(`[data-tab="${tab}"]`);
      target?.focus({ preventScroll: true });
    });
  }
  useWorkbenchCommand("picture", () => reveal("picture"));
  useWorkbenchCommand("voice", () => reveal("voice"));
  useWorkbenchCommand("script", () => reveal("script"));
  useWorkbenchCommand("source", () => inspect("source"));
  useWorkbenchCommand("note", () => inspect("note"));
  useWorkbenchCommand("compare", compare);

  function switchTab(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const next = tabs[(index + tabs.length + (e.key === "ArrowLeft" ? -1 : 1)) % tabs.length];
    setTab(next);
    panel.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  }

  function closeDialog() {
    setSession(null);
    // Deleting a take (or editing it out of a filter) can remove the button
    // the native dialog would normally restore. Keep focus in this pane.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body || hasBlockingModal()) return;
      panel.current
        ?.querySelector<HTMLElement>('.take-choice[tabindex="0"],[data-take-import],.lib-search input')
        ?.focus({ preventScroll: true });
    });
  }

  const addLabel = tab === "voice" ? "导入配音版本" : "导入视频或图片";
  return (
    <aside
      ref={panel}
      className="lib-panel take-inspector"
      aria-label="版本池"
      data-shot-drop={shot?.id}
    >
      {session && <TakeDialog session={session} close={closeDialog} />}
      {!shot ? (
        <div className="lib-empty">请在左侧选择一个镜头</div>
      ) : (
        <>
          <div className="lib-heading">
            <h2 className="truncate" title={shot.title}>
              {shot.title || "未命名镜头"}
              <span> · 抽卡版本池</span>
            </h2>
            {tab !== "script" && takes.length > 0 && (
              <>
                {tab === "picture" && (
                  <button
                    className="lib-action"
                    title={list ? "切换为缩略图" : "切换为列表"}
                    onClick={() => setList(!list)}
                  >
                    {list ? <LayoutGrid size={16} /> : <List size={17} />}
                  </button>
                )}
                <button
                  className="lib-action"
                  aria-label="筛选版本"
                  aria-expanded={searching}
                  title="搜索与筛选版本"
                  onClick={() => (searching ? clearFilter() : setSearching(true))}
                >
                  <ListFilter size={16} />
                </button>
                <button
                  className="lib-action"
                  title={addLabel}
                  disabled={busy}
                  onClick={() => add(shot, slot)}
                >
                  <Plus size={17} />
                </button>
              </>
            )}
          </div>
          <div className="take-tabs" role="group" aria-label="版本与台词">
            {tabs.map((key, i) => (
              <button
                key={key}
                data-tab={key}
                aria-pressed={key === tab}
                onClick={() => setTab(key)}
                onKeyDown={(e) => switchTab(e, i)}
              >
                {key === "picture" ? (
                  <Video size={15} />
                ) : key === "voice" ? (
                  <AudioLines size={15} />
                ) : (
                  <FileText size={15} />
                )}
                {key === "picture"
                  ? `画面 (${shot.picture_takes.length})`
                  : key === "voice"
                    ? `配音 (${shot.voice_takes.length})`
                    : "台词"}
              </button>
            ))}
          </div>
          {tab === "script" ? (
            <ShotText key={shot.id} shot={shot} />
          ) : !takes.length ? (
            <div className="lib-empty take-empty">
              {slot === "picture" ? <Video size={28} /> : <AudioLines size={28} />}
              <p>将{slot === "picture" ? "视频或图片" : "配音文件"}拖到这里</p>
              <button
                className="vd-button"
                data-take-import
                onClick={() => add(shot, slot)}
                disabled={busy}
              >
                <Plus size={16} />
                {addLabel}
              </button>
            </div>
          ) : (
            <>
              {searching && (
                <div
                  className="lib-search-row"
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.stopPropagation();
                      clearFilter();
                      reveal(tab);
                    }
                  }}
                >
                  <div className="lib-search">
                    <Search size={15} />
                    <input
                      autoFocus
                      type="text"
                      aria-label="查找版本"
                      placeholder="版本、文件、备注"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    {query && (
                      <button className="lib-action" title="清空版本搜索" onClick={() => setQuery("")}>
                        <X size={14} />
                      </button>
                    )}
                  </div>
                  <div className="lib-filter" data-active={filter !== "all" || undefined}>
                    <select
                      aria-label="版本状态"
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                    >
                      <option value="all">全部</option>
                      <option value="starred">有星标</option>
                      <option value="noted">有备注</option>
                      <option value="kept">未淘汰</option>
                      <option value="rejected">已淘汰</option>
                    </select>
                    <ChevronDown size={14} />
                  </div>
                </div>
              )}
              <TakeShelf
                key={shot.id + tab}
                slot={slot}
                takes={matches}
                assets={assets}
                list={list}
                active={active}
                locate={locate}
                clearFilter={clearFilter}
                onAction={act}
              />
              {active && asset && (
                <TakeControls
                  key={active.id}
                  session={{ shotId: shot.id, slot, project, take: active, asset, active: true }}
                  expanded={opened}
                  toggle={() => setExpanded(!opened)}
                  locate={() => {
                    clearFilter();
                    setLocate((v) => v + 1);
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </aside>
  );
}
