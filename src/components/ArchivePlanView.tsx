import { useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  FileArchive,
  FileCheck2,
  Folder,
  Image,
  Music2,
  Video,
} from "lucide-react";
import {
  archivePercent,
  type ArchiveEntry,
  type ArchiveOutput,
  type ArchivePlan,
  type ArchiveProgress,
} from "../lib/nativeArchive";

export function size(bytes: number) {
  const i = Math.max(0, Math.min(4, Math.floor(Math.log(Math.max(1, bytes)) / Math.log(1024))));
  return (bytes / 1024 ** i).toFixed(i ? 1 : 0) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][i];
}

export function lastPart(path: string) {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path
  );
}

function entryIcon(entry: ArchiveEntry) {
  if (entry.reason) return CircleAlert;
  if (/\.(png|jpe?g|gif|bmp|webp|avif|heic|heif|tiff?)$/i.test(entry.relative)) return Image;
  if (/\.(wav|aac|mp3|m4a|flac|ogg|oga|opus|aiff?|alac)$/i.test(entry.relative)) return Music2;
  return Video;
}

function Entries({ entries, missing }: { entries: ArchiveEntry[]; missing: number }) {
  const [onlyMissing, filter] = useState(false);
  const [shown, show] = useState(60);
  const sorted = useMemo(() => {
    const blocked = entries.filter((entry) => entry.reason);
    return onlyMissing ? blocked : blocked.concat(entries.filter((entry) => !entry.reason));
  }, [onlyMissing, entries]);
  if (!entries.length) return <p className="archive-empty">工程没有引用素材，副本将只包含工程说明。</p>;
  return (
    <section className="archive-entries" aria-label="原件清单">
      <div className="archive-row">
        <h3>
          {onlyMissing ? "待处理原件" : "原件清单"} · {sorted.length}
        </h3>
        {missing > 0 && missing < entries.length && (
          <label>
            <input
              type="checkbox"
              checked={onlyMissing}
              onChange={(e) => {
                filter(e.target.checked);
                show(60);
              }}
            />
            只看未收集项
          </label>
        )}
      </div>
      <ul>
        {sorted.slice(0, shown).map((entry, i) => {
          const Icon = entryIcon(entry);
          return (
            <li key={entry.relative + "-" + i} data-missing={!!entry.reason}>
              <Icon size={17} aria-hidden />
              <div>
                <strong title={entry.source}>{lastPart(entry.source) || "未指定原件"}</strong>
                <span title={entry.source}>{entry.source || "来源路径为空"}</span>
                {entry.reason ? (
                  <p>{entry.reason}</p>
                ) : (
                  <span>
                    → {entry.relative}
                    {entry.references > 1 && " · 合并 " + entry.references + " 条引用"}
                  </span>
                )}
              </div>
              <span>{entry.reason ? "未收集" : size(entry.bytes)}</span>
            </li>
          );
        })}
      </ul>
      {sorted.length > shown && (
        <button className="vd-button is-quiet" onClick={() => show(shown + 60)}>
          <ChevronDown size={15} />
          再显示 {Math.min(sorted.length - shown, 60)} 个
        </button>
      )}
    </section>
  );
}

export function ArchivePlanView({
  plan,
  zip,
  missing,
  low,
  allow,
  change,
}: {
  plan: ArchivePlan;
  zip: boolean;
  missing: number;
  low: boolean;
  allow: boolean;
  change: (value: boolean) => void;
}) {
  const Icon = zip ? FileArchive : Folder;
  return (
    <>
      <div className="archive-destination">
        <Icon size={25} aria-hidden />
        <div>
          <h3>{lastPart(plan.folder)}</h3>
          <p>{plan.folder}</p>
        </div>
      </div>
      <dl className="archive-stats">
        <div>
          <dt>可收集原件</dt>
          <dd>{plan.entries.length - missing}</dd>
        </div>
        <div>
          <dt>{zip ? "至少需要" : "预计占用"}</dt>
          <dd>{size(plan.bytes)}</dd>
        </div>
        <div>
          <dt>目标可用</dt>
          <dd>{plan.available == null ? "未知" : size(plan.available)}</dd>
        </div>
      </dl>
      <div className="archive-reminders">
        {low && <p role="alert">空间不足，请更换目标目录。</p>}
        {plan.available == null && <p>无法读取目标可用空间，请确认磁盘容量。</p>}
        {!!plan.unused && <p>略过 {plan.unused} 条未被任何分集或剪辑方案引用的素材记录。</p>}
        {zip && <p>预计占用不含新生成的预览图。工程包总大小需小于 4 GiB。</p>}
        {missing > 0 &&
          (zip ? (
            <p role="alert">{missing} 个原件未收集。请调整来源目录或先到素材管理重新连接。</p>
          ) : (
            <label className="archive-offline">
              <input type="checkbox" checked={allow} onChange={(e) => change(e.target.checked)} />
              允许保留 {missing} 个离线引用，稍后在新电脑上重新指定原件
            </label>
          ))}
      </div>
      <Entries entries={plan.entries} missing={missing} />
    </>
  );
}

export function ArchiveWriting({
  plan,
  event,
  count,
  stopping,
}: {
  plan: ArchivePlan;
  event: ArchiveProgress;
  count: number;
  stopping: boolean;
}) {
  const percent = archivePercent(event, plan.bytes);
  return (
    <div className="archive-writing">
      <div className="archive-row">
        <h3>{stopping ? "正在取消并清理…" : "正在整理便携工程"}</h3>
        <span>{percent}%</span>
      </div>
      <progress max={100} value={percent} aria-label="复制进度" />
      <div className="archive-row">
        <p title={event.name}>{event.name}</p>
        <span>
          {event.completed} / {event.count ?? count} · {size(event.bytes)} /{" "}
          {size(event.total ?? plan.bytes)}
        </span>
      </div>
      <p>请保持磁盘连接，取消后会尝试清理本次生成的文件。</p>
    </div>
  );
}

export function ArchiveResult({
  output,
  zip,
  count,
  missing,
}: {
  output: ArchiveOutput;
  zip: boolean;
  count: number;
  missing: number;
}) {
  const [copied, setCopied] = useState<"idle" | "ok" | "manual">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(output.path);
      setCopied("ok");
    } catch {
      setCopied("manual");
    }
  }
  return (
    <div className="archive-complete">
      <FileCheck2 size={34} aria-hidden />
      <h3>{zip ? "工程包已生成" : "便携工程已生成"}</h3>
      <p>
        已整理 {count} 份原件{zip ? "，另生成 " + (output.thumbnails ?? 0) + " 张预览图" : ""}
        。当前仍在编辑原工程。
      </p>
      {!!output.skipped && <p>{output.skipped} 项预览图未能生成，对应的原件已保留。</p>}
      {!!missing && <p>保留了 {missing} 个离线引用，请在目标电脑上通过素材管理重新连接。</p>}
      <div className="archive-saved">
        <span>{output.path}</span>
        <button className="vd-icon" aria-label="复制副本路径" onClick={copy} title="复制路径">
          {copied === "ok" ? <Check size={16} /> : <Copy size={16} />}
        </button>
      </div>
      {copied !== "idle" && (
        <p role="status">
          {copied === "ok" ? "路径已复制" : "无法访问剪贴板，请选择上方路径手动复制。"}
        </p>
      )}
      <p>
        {zip
          ? "在浏览器版或桌面版中直接打开 .vedia.zip 文件，无需解压。"
          : "移动时请带上整个文件夹，在桌面版中打开其中的工程文件。"}
      </p>
    </div>
  );
}
