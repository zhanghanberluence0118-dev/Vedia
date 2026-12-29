import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { errorMessage } from "../lib/api";
import type { BrowserFormat } from "../lib/delivery";
import { Modal } from "./Modal";
import "../styles/exportProgress.css";

type Props =
  | { job: { id: string; percent: number } }
  | { percent: number; format: BrowserFormat; cancel: () => void };

export function RenderProgress(props: Props) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const desktop = "job" in props;
  const percent = desktop ? props.job.percent : props.percent;

  async function stop() {
    if (stopping || percent >= 100) return;
    setStopping(true);
    try {
      if ("job" in props) await invoke("cancel_export", { jobId: props.job.id });
      else props.cancel();
    } catch (err) {
      setError(errorMessage(err));
      setStopping(false);
    }
  }

  return (
    <Modal label="导出进度" className="export-progress" close={desktop ? undefined : stop}>
      <div className="export-progress-top">
        <h2>
          {stopping
            ? "正在停止编码…"
            : percent === 0
              ? "正在准备素材…"
              : desktop || props.format === "mp4"
                ? "导出 H.264 MP4"
                : "导出 WebM"}
        </h2>
        <span>{percent}%</span>
      </div>
      <progress aria-label="编码进度" value={percent} max={100} />
      <p>
        {desktop
          ? "完成后才会写入目标视频。取消会移除未完成的临时文件。"
          : "正在本机处理。请保留此窗口，完成后将开始下载。"}
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="vd-modal-actions">
        <button className="vd-button" disabled={stopping || percent >= 100} onClick={stop}>
          取消导出
        </button>
      </div>
    </Modal>
  );
}
