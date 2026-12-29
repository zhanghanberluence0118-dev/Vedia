import { ChevronDown, Check, TriangleAlert, CircleAlert } from "lucide-react";
import { useState } from "react";
import type { Issue } from "../lib/review";

export function DeliveryIssues({
  issues,
  working,
  visit,
}: {
  issues: Issue[];
  working: boolean;
  visit: (issue: Issue) => void;
}) {
  const [expanded, setExpanded] = useState(30);
  const [details, showDetails] = useState(false);
  if (!issues.length)
    return (
      <div className="delivery-ready">
        <Check size={15} aria-hidden />
        出片检查通过
      </div>
    );
  const errors = issues.filter((issue) => issue.blocking).length;
  const silent = issues.filter((issue) => issue.silentDialogue).length;
  const group = silent > 1;
  const list = group && !details ? issues.filter((issue) => !issue.silentDialogue) : issues;
  return (
    <section className="delivery-issues" aria-label="出片检查">
      <h3>
        出片检查{" "}
        <span>
          {errors > 0 && errors + " 项需处理"}
          {errors > 0 && issues.length > errors && " · "}
          {issues.length > errors && issues.length - errors + " 项提醒"}
        </span>
      </h3>
      {group && (
        <button
          className="delivery-group"
          aria-expanded={details}
          onClick={() => showDetails(!details)}
        >
          <TriangleAlert size={15} aria-hidden />
          {silent} 个镜头的台词未配音，也未附字幕
          <ChevronDown size={14} aria-hidden />
        </button>
      )}
      <ul>
        {list.slice(0, expanded).map((issue, i) => {
          const Icon = issue.blocking ? CircleAlert : TriangleAlert;
          const action = issue.review
            ? "查看批注"
            : issue.missingId
              ? "重新指定"
              : issue.shotId
                ? "定位镜头"
                : null;
          return (
            <li key={i} data-blocking={issue.blocking || undefined}>
              <Icon size={15} aria-hidden />
              <div>
                <strong>{issue.label}</strong>
                <p>{issue.detail}</p>
              </div>
              {action && (
                <button className="vd-button is-quiet" disabled={working} onClick={() => visit(issue)}>
                  {action}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {list.length > expanded && (
        <button className="vd-button is-quiet" onClick={() => setExpanded(expanded + 30)}>
          再显示 {Math.min(30, list.length - expanded)} 项
        </button>
      )}
    </section>
  );
}
