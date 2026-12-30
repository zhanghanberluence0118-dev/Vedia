import { ChevronDown } from "lucide-react";
import { aspects, rates } from "../lib/formats";
import { projectRate } from "../lib/time";
import { useWorkbenchStore as useStore } from "../store/useWorkbenchStore";
import "../styles/format.css";

export function SetupFormat() {
  const settings = useStore((s) => s.project.settings);
  const busy = useStore((s) => !!s.busyLabel);
  const update = useStore((s) => s.updateProjectMeta);
  const current = projectRate(settings.fps);
  return (
    <div className="setup-format">
      <h3>工程画幅</h3>
      <div role="group" aria-label="画幅预设">
        {aspects.map(([aspect, name]) => (
          <button
            key={aspect}
            aria-pressed={settings.aspect === aspect}
            disabled={busy}
            onClick={() => update({ aspect })}
            aria-label={name + " " + aspect}
          >
            <i aria-hidden data-shape={aspect} />
            <span>{aspect}</span>
          </button>
        ))}
      </div>
      <div className="setup-resolution">
        <span>分辨率</span>
        <span>
          {settings.width} × {settings.height}
        </span>
      </div>
      <label>
        帧率
        <span>
          <select
            aria-label="时间线帧率"
            disabled={busy}
            value={current}
            onChange={(e) => update({ fps: e.target.value })}
          >
            {!rates.some(([value]) => value === current) && (
              <option value={current}>{current} fps</option>
            )}
            {rates.map(([value, label]) => (
              <option key={value} value={value}>
                {label} fps
              </option>
            ))}
          </select>
          <ChevronDown size={13} aria-hidden />
        </span>
      </label>
      <p>导入后，在这里比较和选用版本。</p>
    </div>
  );
}
