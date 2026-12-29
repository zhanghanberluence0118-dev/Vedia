import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, CornerDownLeft, Keyboard, Search, Timer, X } from "lucide-react";
import { searchCommands, searchPosition, searchShots, shotMatch } from "../lib/commandSearch";
import type { WorkbenchCommand } from "../lib/commands";
import { shortcutText } from "../lib/keys";
import { formatTimecode } from "../lib/time";
import { shotAt } from "../lib/timeline";
import { episodeLength } from "../lib/transport";
import type { AssembledShot } from "../types/vedia";
import { assembleEpisode, useWorkbenchStore as store } from "../store/useWorkbenchStore";
import { commandCatalog, type PaletteCommand } from "./commandCatalog";
import { Modal } from "./Modal";
import { ShotStill } from "./ShotReel";
import type { WorkspaceLayout } from "./useWorkspaceLayout";
import "../styles/commands.css";

type Destination = { time: number; label: string; number?: string; shot?: AssembledShot };
type Result = { group: string; target: PaletteCommand | Destination };
type Props = {
  layout: WorkspaceLayout;
  shortcuts: boolean;
  close: () => void;
  run: (id: WorkbenchCommand | number) => void;
};

// Keep only action IDs for this window. Search terms, dialogue, shot names,
// file paths and time positions are never added to persistent history.
let recent: WorkbenchCommand[] = [];
const repeatable = new Set<WorkbenchCommand>([
  "compare",
  "source",
  "manage-media",
  "import-board",
  "import-script",
  "timecode",
  "trim",
  "episode-cuts",
  "search-shots",
  "export-video",
  "review-list",
  "transcript",
  "mixer",
  "review-note",
  "script",
  "note",
  "picture",
  "voice",
  "grid",
  "guides",
  "captions",
  "zoom-fit",
  "add-picture",
  "add-voice",
  "add-music",
]);

function resultsFor(
  query: string,
  shortcuts: boolean,
  commands: PaletteCommand[],
  shots: AssembledShot[],
  fps: string,
  current: number,
) {
  const q = query.normalize("NFKC").trim();
  const results: Result[] = [];
  let info = "";
  const position = shortcuts ? null : searchPosition(query, fps, current, episodeLength(shots));
  if (position?.time !== undefined) {
    const shot = shots[shotAt(shots, position.time)];
    results.push({
      group: "时间线",
      target: { time: position.time, label: shot?.title || "跳转至播放位置" },
    });
  } else if (position?.error) info = position.error;
  if (!shortcuts && q.startsWith("@")) return { results, info };
  const commandsOnly = shortcuts || q.startsWith(">");
  const pattern = q.startsWith(">") ? q.slice(1).trim() : q;
  const matches = searchCommands(commands, pattern, recent, shortcuts);
  const addCommands = () => {
    if (!shortcuts && q.startsWith("#")) return;
    for (const { item, recent } of matches)
      results.push({ group: recent ? "最近使用" : pattern ? "命令" : item.group, target: item });
  };
  const addShots = () => {
    if (commandsOnly || !q) return;
    const { hits, more } = searchShots(shots, q);
    if (more) info = "仅显示前 24 个匹配镜头，继续输入可缩小范围";
    for (const { shot, number } of hits) {
      results.push({
        group: "本集镜头",
        target: {
          time: shot.timeline_start_us,
          shot,
          number: String(number).padStart(2, "0"),
          label: shot.title || "未命名镜头",
        },
      });
    }
  };
  if (matches.length && (matches[0].score >= 3 || !q)) {
    addCommands();
    addShots();
  } else {
    addShots();
    addCommands();
  }
  return { results, info };
}

const MatchedText = memo(function MatchedText({ text, query }: { text: string; query: string }) {
  const match = shotMatch(text.replace(/\s+/gu, " "), query);
  if (!match) return text;
  return (
    <span className="quick-match" title={text}>
      <span dir="rtl">
        <bdi>{match.before}</bdi>
      </span>
      <mark>{match.hit}</mark>
      <span>{match.after}</span>
    </span>
  );
});

function ResultContent({ target, query }: { target: Result["target"]; query: string }) {
  if ("time" in target) {
    return (
      <>
        {target.shot ? (
          <span className="quick-still">
            <ShotStill shot={target.shot} />
          </span>
        ) : (
          <Timer size={18} aria-hidden />
        )}
        <span className="quick-label">
          {target.shot ? (
            <span className="quick-title">
              <span>{target.number}　</span>
              <span>
                <MatchedText text={target.label} query={query} />
              </span>
            </span>
          ) : (
            target.label
          )}
          {target.shot?.dialogue_text && (
            <small>
              <MatchedText text={target.shot.dialogue_text} query={query} />
            </small>
          )}
        </span>
        <time>{formatTimecode(target.time)}</time>
      </>
    );
  }
  const Icon = target.icon;
  return (
    <>
      <Icon size={17} aria-hidden />
      <span className="quick-label">{target.label}</span>
      {target.disabled && <span className="quick-disabled">{target.disabled}</span>}
      {target.keys && <kbd>{shortcutText(target.keys)}</kbd>}
    </>
  );
}

export function CommandPalette({ layout, shortcuts, close, run }: Props) {
  const [keys, showKeys] = useState(shortcuts);
  const [query, search] = useState("");
  const [index, select] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const id = (i: number) => listId + "-item-" + i;
  const project = store((s) => s.project);
  const time = store((s) => s.playheadUs);
  const shots = assembleEpisode(project);
  const catalog = useMemo(() => commandCatalog(layout), [layout, project, time]);
  const { results, info } = useMemo(
    () => resultsFor(query, keys, catalog, shots, project.settings.fps, time),
    [query, keys, catalog, shots, project.settings.fps, time],
  );
  const current = Math.min(index, results.length - 1);
  const active = results[current];
  const label = keys ? "键盘快捷键" : "命令搜索";
  const keyboard = useRef(true);
  const composing = useRef(false);
  const status = info || (!results.length ? "没有匹配结果" : results.length + " 项结果");
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [keys]);
  useLayoutEffect(() => {
    if (keyboard.current && active) {
      list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }, [current, active]);
  function change(value: string) {
    keyboard.current = true;
    search(value);
    select(0);
    if (list.current) list.current.scrollTop = 0;
  }
  function switchKeys() {
    showKeys(!keys);
    change("");
  }
  function choose(row?: Result) {
    if (!row || store.getState().busyLabel || composing.current) return;
    const target = row.target;
    if ("time" in target) return run(target.time);
    if (target.disabled) return;
    if (target.command === "shortcuts" || target.command === "palette") {
      if (keys !== (target.command === "shortcuts")) switchKeys();
      else change("");
      return;
    }
    if (repeatable.has(target.command))
      recent = [target.command, ...recent.filter((k) => k !== target.command)].slice(0, 3);
    run(target.command);
  }
  function move(e: KeyboardEvent<HTMLInputElement>) {
    if (
      e.nativeEvent.isComposing ||
      composing.current ||
      e.keyCode === 229 ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey
    )
      return;
    let next: number;
    const size = results.length;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) choose(active);
      return;
    }
    if (!size) return;
    if (e.key === "ArrowDown") next = (current + 1) % size;
    else if (e.key === "ArrowUp") next = (current - 1 + size) % size;
    else if (e.key === "PageDown") next = Math.min(current + 7, size - 1);
    else if (e.key === "PageUp") next = Math.max(current - 7, 0);
    else if (!query && e.key === "Home") next = 0;
    else if (!query && e.key === "End") next = size - 1;
    else return;
    e.preventDefault();
    keyboard.current = true;
    select(next);
  }
  return (
    <Modal className="quick" label={label} close={close} dismissOutside>
      <div className="quick-head">
        <Search size={21} aria-hidden />
        <input
          ref={input}
          autoFocus
          value={query}
          role="combobox"
          spellCheck={false}
          autoComplete="off"
          placeholder={keys ? "搜索操作或快捷键" : "搜索命令、台词、#镜号或时间码"}
          aria-label={keys ? "搜索快捷键" : "搜索命令、镜头或时间码"}
          aria-controls={listId}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={active ? id(current) : undefined}
          onChange={(e) => change(e.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={move}
        />
        <button className="vd-icon" aria-label="关闭搜索" onClick={close} title="关闭搜索 (Esc)">
          <X size={17} />
        </button>
      </div>
      <div ref={list} className="quick-list" role="listbox" id={listId} aria-label="搜索结果">
        {results.map((row, i) => {
          const { target, group } = row;
          const blocked = "disabled" in target && !!target.disabled;
          const newGroup = !i || results[i - 1].group !== group;
          return (
            <div
              role="presentation"
              key={
                "command" in target
                  ? target.command
                  : target.shot
                    ? "shot:" + target.shot.shot_id
                    : "position"
              }
            >
              {newGroup && (
                <div className="quick-group" aria-hidden>
                  {group}
                </div>
              )}
              <div
                role="option"
                id={id(i)}
                aria-selected={current === i}
                aria-disabled={blocked}
                onPointerMove={(e) => {
                  if (e.pointerType === "mouse" && (e.movementX || e.movementY)) {
                    keyboard.current = false;
                    select(i);
                  }
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(row)}
              >
                <ResultContent target={target} query={query} />
              </div>
            </div>
          );
        })}
        {!results.length && (
          <div className="quick-empty">
            <strong>{info || "没有匹配结果"}</strong>
            <span>{keys ? "可输入操作名称或按键" : "试试「分割」、#2 或 00:04.5"}</span>
          </div>
        )}
      </div>
      <span role="status" className="sr-only">
        {status}
      </span>
      <footer className="quick-foot">
        <button className="vd-button is-quiet" onClick={switchKeys} aria-pressed={keys}>
          {keys ? <Search size={15} /> : <Keyboard size={16} />}
          {keys ? "所有命令" : "键盘快捷键"}
        </button>
        {active && "disabled" in active.target && active.target.disabled ? (
          <span>{active.target.disabled}</span>
        ) : info && results.length ? (
          <span>{info}</span>
        ) : (
          <>
            <span>
              <ArrowUp />
              <ArrowDown />
              选择
            </span>
            <span>
              <CornerDownLeft />
              确认
            </span>
          </>
        )}
      </footer>
    </Modal>
  );
}
