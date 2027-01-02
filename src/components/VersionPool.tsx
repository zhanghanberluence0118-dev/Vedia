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
  Video,
  X,
} from "lucide-react";
import { importShotMedia } from "../lib/drop";
import { useWorkbenchCommand } from "../lib/commands";
import { selectedShot } from "../lib/shotSelection";
import { assembleEpisode, indexAssets, useWorkbenchStore } from "../store/useWorkbenchStore";
import type { Shot, Take } from "../types/vedia";
import { hasBlockingModal } from "./Modal";
import { DeferredDialog } from "./DeferredDialog";
import type { Session } from "./TakeDialog";
import { TakeControls } from "./TakeControls";
import { TakeShelf, type TakeAction, type TakeSlot } from "./TakeShelf";
import "./versionPool.css";
import { isStarter } from "../lib/formats";
import { SetupFormat } from "./SetupFormat";

const tabs = ["picture", "voice", "script"] as const;
type Tab = (typeof tabs)[number];
const loadTakeDialog = () => import("./TakeDialog");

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
      <ShotTransition shot={shot} />
    </div>
  );
}

function ShotTransition({ shot }: { shot: Shot }) {
  const { updateShotTransition } = useWorkbenchStore.getState();
  const kind = shot.transition_out?.kind ?? "none";
  const duration = shot.transition_out?.duration_us ?? 300_000;
  return (
    <label className="take-transition">
      接到下一镜
      <select
        aria-label="切点转场"
        value={kind}
        onChange={(e) => {
          const next = e.target.value;
          updateShotTransition(
            shot.id,
            next === "dissolve" || next === "fade_black"
              ? { kind: next, duration_us: duration }
              : null,
          );
        }}
      >
        <option value="none">硬切</option>
        <option value="dissolve">叠化 0.3 秒</option>
        <option value="fade_black">黑场 0.3 秒</option>
      </select>
    </label>
  );
}

const normalize = (v: string) => v.trim().normalize("NFKC").toLocaleLowerCase();
const noTakes: Take[] = [];

export function VersionPool({
  selecting = false,
  onChoose,
}: {
  selecting?: boolean;
  onChoose?: () => void;
}) {
  const project = useWorkbenchStore((s) => s.project);
  const id = useWorkbenchStore((s) => s.selectedShotId);
  const busy = useWorkbenchStore((s) => !!s.busyLabel);
  const { showToast, updateTake, activateTake } = useWorkbenchStore.getState();
  const shot = useMemo(() => selectedShot(project, id), [project, id]);
  const assets = indexAssets(project.assets);
  const [tab, setTab] = useState<Tab>("picture");
  const [session, setSession] = useState<Session | null>(null);
  const [list, setList] = useState(false);
  const [opened, setExpanded] = useState(false);
  const [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [locate, setLocate] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const slot = tab === "voice" ? "voice" : "picture";
  const takes = (slot === "picture" ? shot?.picture_takes : shot?.voice_takes) ?? noTakes;
  const activeId = slot === "picture" ? shot?.active_picture_id : shot?.active_voice_id;
  const active = takes.find((t) => t.id === activeId);
  const asset = active && assets.get(active.asset_id);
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
    if (await importShotMedia(target.id, slot)) clearFilter();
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
      onChoose?.();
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
    if (active) return act(kind, active);
    const other = slot === "picture" ? "voice" : "picture";
    const choice =
      other === "voice"
        ? shot?.voice_takes.find((t) => t.id === shot.active_voice_id)
        : shot?.picture_takes.find((t) => t.id === shot.active_picture_id);
    if (choice) {
      setTab(other);
      act(kind, choice, other);
    } else showToast("info", "本镜还未选用画面或配音。");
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

  const setup = tab === "picture" && isStarter(project);
  const addLabel = tab === "voice" ? "导入配音版本" : "导入视频或图片";
  return (
    <aside
      ref={panel}
      className="lib-panel take-inspector"
      aria-label="版本池"
      data-selecting={selecting || undefined}
      data-shot-drop={shot?.id}
    >
      {session && (
        <DeferredDialog
          load={loadTakeDialog}
          props={{ session, close: closeDialog, onChoose }}
          close={closeDialog}
        />
      )}
      {!shot ? (
        <div className="lib-empty">请在左侧选择一个镜头</div>
      ) : (
        <>
          <div className="lib-heading">
            <h2 className="truncate" title={shot.title}>
              {shot.title || "未命名镜头"}
            </h2>
            {setup && (
              <button
                className="lib-action"
                data-take-import
                title={addLabel}
                aria-label={addLabel}
                onClick={() => add(shot, "picture")}
                disabled={busy}
              >
                <Plus size={17} />
              </button>
            )}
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
                aria-label={
                  key === "picture"
                    ? "画面 (" + shot.picture_takes.length + ")"
                    : key === "voice"
                      ? "配音 (" + shot.voice_takes.length + ")"
                      : "台词"
                }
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
                {key === "picture" ? "画面" : key === "voice" ? "配音" : "台词"}
                {key !== "script" &&
                  (key === "picture" ? shot.picture_takes : shot.voice_takes).length > 0 && (
                    <span>{(key === "picture" ? shot.picture_takes : shot.voice_takes).length}</span>
                  )}
              </button>
            ))}
          </div>
          {tab === "script" ? (
            <ShotText key={shot.id} shot={shot} />
          ) : setup ? (
            <SetupFormat />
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
                selecting={selecting && !searching}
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
              {selecting && (
                <button className="vd-button take-new" onClick={() => add(shot, slot)} disabled={busy}>
                  <Plus size={15} />
                  添加版本
                </button>
              )}
            </>
          )}
        </>
      )}
    </aside>
  );
}
