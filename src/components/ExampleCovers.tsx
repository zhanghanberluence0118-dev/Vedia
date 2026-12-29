import { Film, Play } from "lucide-react";
import { exampleNames, type ExampleId } from "../lib/example";
import { LibraryThumbnail } from "./LibraryControls";

import tide from "../assets/late-tide.webp";
import train from "../assets/last-train.webp";
import "../styles/covers.css";

const covers = { "late-tide": tide, "last-train": train };
const descriptions = {
  "late-tide": "静帧分镜",
  "last-train": "动画短片",
};
const times = { "late-tide": "00:16", "last-train": "00:15" };
const ids: ExampleId[] = ["late-tide", "last-train"];

export function ExampleCovers({
  open,
  disabled,
  welcome = false,
}: {
  welcome?: boolean;
  open: (id: ExampleId) => void;
  disabled: boolean;
}) {
  return (
    <div className="project-covers">
      {ids.map((id) => (
        <button
          key={id}
          onClick={() => open(id)}
          disabled={disabled}
          aria-label={(welcome ? "打开示例《" : "试剪《") + exampleNames[id] + "》"}
        >
          <span className="project-cover-image">
            <LibraryThumbnail url={covers[id]} fallback={<Film size={22} aria-hidden />} />
            <time>{times[id]}</time>
            <i>
              <Play size={16} fill="currentColor" strokeWidth={1} />
            </i>
          </span>
          <span className="project-cover-title">
            {exampleNames[id]}
            <small>{descriptions[id]}</small>
          </span>
        </button>
      ))}
    </div>
  );
}
