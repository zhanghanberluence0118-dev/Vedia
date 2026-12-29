import { Film, Play } from "lucide-react";
import { exampleNames, exampleCover, type ExampleId } from "../lib/example";
import { LibraryThumbnail } from "./LibraryControls";

const descriptions = {
  "late-tide": "静帧分镜",
  "last-train": "动画短片",
};
const times = { "late-tide": "00:16", "last-train": "00:15" };
const ids: ExampleId[] = ["late-tide", "last-train"];

export function ExampleCovers({
  open,
  disabled,
}: {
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
          aria-label={"试剪《" + exampleNames[id] + "》"}
        >
          <span className="project-cover-image">
            <LibraryThumbnail url={exampleCover(id)} fallback={<Film size={22} aria-hidden />} />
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
